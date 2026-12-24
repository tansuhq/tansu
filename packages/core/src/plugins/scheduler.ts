import { type CheckedCadence, type Job, nextRun } from "@tansuhq/sdk";
import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { Hono } from "hono";
import { type ApiEnv, requireRole } from "../auth/http.ts";
import type { Database } from "../database.ts";
import { describeError } from "../http-errors.ts";

// Scheduled jobs (M2-12, docs/plugin-api.md "Scheduled jobs"). Each ready
// plugin's `api.schedule` registrations run here, at wall-clock times in the
// instance's time zone. One timer wakes for the earliest due job, at least
// hourly so a clock or time-zone change is caught up. A job never runs over
// itself; a run missed while the server was down runs once at boot; a
// failure is logged and stored, and nothing else stops.

/** Mirror of migrations/0007_jobs.sql. */
export const jobsTable = sqliteTable(
  "_tansu_jobs",
  {
    pluginId: text("plugin_id").notNull(),
    name: text("name").notNull(),
    nextRunAt: text("next_run_at").notNull(),
    lastStartedAt: text("last_started_at"),
    lastFinishedAt: text("last_finished_at"),
    lastOutcome: text("last_outcome", { enum: ["ok", "failed"] }),
    lastError: text("last_error"),
  },
  (table) => [primaryKey({ columns: [table.pluginId, table.name] })],
);

/** A job; one without a cadence is switched off until `setCadence` gives it one. */
export type ScheduledJob = { pluginId: string; name: string; cadence: CheckedCadence | null; job: Job };

/** What the admin sees of one job. */
export type JobState = {
  plugin: string;
  name: string;
  cadence: CheckedCadence;
  running: boolean;
  nextRunAt: string;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastOutcome: "ok" | "failed" | null;
  lastError: string | null;
};

/** setTimeout and clearTimeout, injectable for tests. A callback's promise is the tick it starts. */
export type Timers = { set(callback: () => unknown, ms: number): unknown; clear(handle: unknown): void };

export type Scheduler = {
  /** Reads the stored runs, runs each missed job once, and arms the timer. */
  start(): Promise<void>;
  /** Clears the timer and aborts the jobs that are running. */
  stop(): void;
  /** Gives one job a new cadence and computes its next run, or switches it off with null; unknown jobs are ignored. */
  setCadence(pluginId: string, name: string, cadence: CheckedCadence | null): Promise<void>;
  /** Computes every next run again, after the instance's time zone changed. */
  reschedule(): Promise<void>;
  /** Runs every job that is due, then arms the timer for the next. */
  tick(): Promise<void>;
  /** Every job that is on, by plugin then name, with its stored state. */
  list(): Promise<JobState[]>;
  /** Resolves once no job is running. */
  idle(): Promise<void>;
};

const MAX_WAIT_MS = 3_600_000;
const ERROR_LENGTH = 500;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, ERROR_LENGTH);

const defaultTimers: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The next run of a job that is off: no clock gets there, and it is never stored. */
const NEVER = new Date(8.64e15);

type Entry = ScheduledJob & { next: Date; running: Promise<void> | null; controller: AbortController | null };

export function createScheduler(options: {
  db: Database;
  jobs: readonly ScheduledJob[];
  now: () => Date;
  timeZone: () => string;
  log: (line: string) => void;
  timers?: Timers;
}): Scheduler {
  const { db, now, timeZone, log } = options;
  const timers = options.timers ?? defaultTimers;
  const entries: Entry[] = options.jobs.map((job) => ({
    ...job,
    next: new Date(0),
    running: null,
    controller: null,
  }));
  const nextOf = (entry: Entry, after: Date) => (entry.cadence ? nextRun(entry.cadence, after, timeZone()) : NEVER);
  let timer: unknown = null;
  let stopped = false;

  const write = (level: string, text: string, entry: Entry, fields: Record<string, unknown> = {}) =>
    log(JSON.stringify({ level, message: text, plugin: entry.pluginId, job: entry.name, ...fields }));

  // The store follows the scheduler; a write that fails (the database
  // closing at shutdown) is logged, and the job's run is not undone.
  const store = async (entry: Entry, values: Partial<typeof jobsTable.$inferInsert>) => {
    try {
      const insert = db
        .insert(jobsTable)
        .values({ pluginId: entry.pluginId, name: entry.name, nextRunAt: entry.next.toISOString(), ...values });
      await (Object.keys(values).length
        ? insert.onConflictDoUpdate({ target: [jobsTable.pluginId, jobsTable.name], set: values })
        : insert.onConflictDoNothing());
    } catch (error) {
      write("error", "job state not stored", entry, { error: describeError(error) });
    }
  };

  const run = (entry: Entry, at: Date) => {
    const controller = new AbortController();
    entry.controller = controller;
    entry.running = (async () => {
      // The job starts at once; its start is stored meanwhile.
      const started = store(entry, { nextRunAt: entry.next.toISOString(), lastStartedAt: at.toISOString() });
      let outcome: { lastOutcome: "ok" | "failed"; lastError: string | null } = { lastOutcome: "ok", lastError: null };
      try {
        await entry.job({ signal: controller.signal, now: new Date(at) });
      } catch (error) {
        outcome = { lastOutcome: "failed", lastError: message(error) };
        // The message may quote the plugin's data: admins read it in Settings, the log gets the name (rule 29).
        write("error", "job failed", entry, { error: describeError(error) });
      }
      await started;
      await store(entry, { lastFinishedAt: now().toISOString(), ...outcome });
      entry.running = null;
      entry.controller = null;
    })();
  };

  const arm = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
    if (stopped || entries.length === 0) return;
    const earliest = Math.min(...entries.map((entry) => entry.next.getTime()));
    const wait = Math.min(Math.max(earliest - now().getTime(), 0), MAX_WAIT_MS);
    timer = timers.set(() => scheduler.tick(), wait);
  };

  const scheduler: Scheduler = {
    async start() {
      const rows = await db.select().from(jobsTable);
      const at = now();
      for (const entry of entries) {
        if (!entry.cadence) {
          entry.next = NEVER;
          continue;
        }
        const row = rows.find((r) => r.pluginId === entry.pluginId && r.name === entry.name);
        // Missed while down: due now, once. New, or not yet due: the next slot.
        entry.next = row && new Date(row.nextRunAt) <= at ? at : nextOf(entry, at);
        if (!row) await store(entry, {});
      }
      await scheduler.tick();
    },

    stop() {
      stopped = true;
      if (timer !== null) timers.clear(timer);
      timer = null;
      for (const entry of entries) entry.controller?.abort();
    },

    async setCadence(pluginId, name, cadence) {
      const entry = entries.find((e) => e.pluginId === pluginId && e.name === name);
      if (!entry) return;
      entry.cadence = cadence;
      entry.next = nextOf(entry, now());
      if (cadence) await store(entry, { nextRunAt: entry.next.toISOString() });
      arm();
    },

    async reschedule() {
      const at = now();
      for (const entry of entries) {
        entry.next = nextOf(entry, at);
        if (entry.cadence) await store(entry, { nextRunAt: entry.next.toISOString() });
      }
      arm();
    },

    async tick() {
      if (stopped) return;
      const at = now();
      for (const entry of entries) {
        if (entry.next > at) continue;
        entry.next = nextOf(entry, at);
        if (entry.running) {
          write("warn", "job skipped: still running", entry);
          await store(entry, { nextRunAt: entry.next.toISOString() });
        } else run(entry, at);
      }
      arm();
    },

    async list() {
      const rows = await db.select().from(jobsTable);
      return entries
        .flatMap((entry): JobState[] => {
          if (!entry.cadence) return [];
          const row = rows.find((r) => r.pluginId === entry.pluginId && r.name === entry.name);
          return [
            {
              plugin: entry.pluginId,
              name: entry.name,
              cadence: entry.cadence,
              running: entry.running !== null,
              nextRunAt: entry.next.toISOString(),
              lastStartedAt: row?.lastStartedAt ?? null,
              lastFinishedAt: row?.lastFinishedAt ?? null,
              lastOutcome: row?.lastOutcome ?? null,
              lastError: row?.lastError ?? null,
            },
          ];
        })
        .sort((a, b) => a.plugin.localeCompare(b.plugin) || a.name.localeCompare(b.name));
    },

    async idle() {
      for (;;) {
        const running = entries.flatMap((entry) => (entry.running ? [entry.running] : []));
        if (running.length === 0) return;
        await Promise.all(running);
      }
    },
  };
  return scheduler;
}

/** GET /api/_tansu/jobs: every scheduled job and its last and next run, for the admin. */
export function jobRoutes(api: Hono<ApiEnv>, scheduler: Pick<Scheduler, "list">): void {
  api.get("/_tansu/jobs", requireRole("admin"), async (c) => c.json({ jobs: await scheduler.list() }));
}
