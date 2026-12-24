import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, readMigrations } from "@tansuhq/adapter-node";
import {
  CORE_MIGRATIONS_OWNER,
  createScheduler,
  createUser,
  type PasswordHasher,
  runMigrations,
  type ScheduledJob,
  type Scheduler,
  type Timers,
} from "@tansuhq/core";
import type { Job } from "@tansuhq/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot, coreMigrationsDir } from "../src/boot.ts";

// The core's scheduler (M2-12) over a real database and a fixed clock:
// cadences in the instance's time zone, no overlap, one catch-up run, and
// failures that are logged and stored without stopping anything.

type Database = ReturnType<typeof openDatabase>;
const opened: Database[] = [];
const schedulers: Scheduler[] = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) scheduler.stop();
  for (const database of opened.splice(0)) await database.close();
});

async function database() {
  const dir = mkdtempSync(join(tmpdir(), "tansu-scheduler-"));
  const db = openDatabase(join(dir, "tansu.sqlite"));
  opened.push(db);
  await runMigrations(db, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrationsDir()) }], {
    backupDir: join(dir, "backups"),
  });
  return db;
}

/** A clock and timers the test moves by hand: a timer fires only through `advance`. */
function fakeTime(start: string) {
  let now = new Date(start).getTime();
  const timers = new Map<number, { at: number; callback: () => unknown }>();
  let id = 0;
  const api: Timers = {
    set: (callback, ms) => {
      timers.set(++id, { at: now + ms, callback });
      return id;
    },
    clear: (handle) => {
      timers.delete(handle as number);
    },
  };
  return {
    now: () => new Date(now),
    timers: api,
    pending: () => [...timers.values()].map((timer) => new Date(timer.at).toISOString()),
    /** Moves the clock to `to`, firing each timer due on the way and waiting for what it starts. */
    async advance(to: string) {
      const target = new Date(to).getTime();
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        await due[1].callback();
      }
      now = target;
    },
  };
}

function setup(
  db: Database,
  clock: ReturnType<typeof fakeTime>,
  jobs: ScheduledJob[],
  options: { timeZone?: () => string } = {},
) {
  const logs: Record<string, unknown>[] = [];
  const scheduler = createScheduler({
    db: db.db,
    jobs,
    now: clock.now,
    timeZone: options.timeZone ?? (() => "Europe/Rome"),
    log: (line) => logs.push(JSON.parse(line)),
    timers: clock.timers,
  });
  schedulers.push(scheduler);
  return { scheduler, logs };
}

const recorder = () => {
  const runs: string[] = [];
  const job: Job = ({ now }) => {
    runs.push(now.toISOString());
  };
  return { runs, job };
};

describe("the scheduler", () => {
  it("runs a daily job at the local time across the change to summer time in Rome", async () => {
    const db = await database();
    const clock = fakeTime("2026-03-27T12:00:00Z");
    const { runs, job } = recorder();
    const { scheduler } = setup(db, clock, [
      { pluginId: "tides", name: "refresh", cadence: { every: "day", at: "06:00" }, job },
    ]);
    await scheduler.start();
    expect(runs).toEqual([]);
    for (const to of ["2026-03-28T12:00:00Z", "2026-03-29T12:00:00Z", "2026-03-30T12:00:00Z"]) {
      await clock.advance(to);
      await scheduler.idle();
    }
    // 06:00 CET is 05:00 UTC; from 29 March, 06:00 CEST is 04:00 UTC.
    expect(runs).toEqual(["2026-03-28T05:00:00.000Z", "2026-03-29T04:00:00.000Z", "2026-03-30T04:00:00.000Z"]);
  });

  it("stores the last run, its outcome and the next run, and lists them for the admin", async () => {
    const db = await database();
    const clock = fakeTime("2026-06-01T10:30:00Z");
    const { scheduler } = setup(db, clock, [
      { pluginId: "tides", name: "refresh", cadence: { every: "hour", minute: 0 }, job: () => {} },
      { pluginId: "moon", name: "phase", cadence: { every: "month", day: 31, at: "03:00" }, job: () => {} },
    ]);
    await scheduler.start();
    await clock.advance("2026-06-01T11:00:00Z");
    await scheduler.idle();
    expect(await scheduler.list()).toEqual([
      {
        plugin: "moon",
        name: "phase",
        cadence: { every: "month", day: 31, at: "03:00" },
        running: false,
        nextRunAt: "2026-06-30T01:00:00.000Z",
        lastStartedAt: null,
        lastFinishedAt: null,
        lastOutcome: null,
        lastError: null,
      },
      {
        plugin: "tides",
        name: "refresh",
        cadence: { every: "hour", minute: 0 },
        running: false,
        nextRunAt: "2026-06-01T12:00:00.000Z",
        lastStartedAt: "2026-06-01T11:00:00.000Z",
        lastFinishedAt: "2026-06-01T11:00:00.000Z",
        lastOutcome: "ok",
        lastError: null,
      },
    ]);
  });

  it("never runs a job over itself: a slot that comes while it runs is skipped and logged", async () => {
    const db = await database();
    const clock = fakeTime("2026-06-01T10:30:00Z");
    let release: () => void = () => {};
    const starts: string[] = [];
    const slow: Job = ({ now }) => {
      starts.push(now.toISOString());
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    const { scheduler, logs } = setup(db, clock, [
      { pluginId: "tides", name: "slow", cadence: { every: "hour", minute: 0 }, job: slow },
    ]);
    await scheduler.start();
    await clock.advance("2026-06-01T11:00:00Z");
    expect((await scheduler.list())[0]?.running).toBe(true);
    await clock.advance("2026-06-01T12:00:00Z");
    expect(starts).toEqual(["2026-06-01T11:00:00.000Z"]);
    expect(logs).toContainEqual(
      expect.objectContaining({ level: "warn", message: "job skipped: still running", plugin: "tides", job: "slow" }),
    );
    release();
    await scheduler.idle();
    await clock.advance("2026-06-01T13:00:00Z");
    expect(starts).toEqual(["2026-06-01T11:00:00.000Z", "2026-06-01T13:00:00.000Z"]);
    release();
    await scheduler.idle();
  });

  it("runs a job missed while the server was down once at boot, not once per missed slot", async () => {
    const db = await database();
    const first = fakeTime("2026-06-01T10:30:00Z");
    const { runs, job } = recorder();
    const jobs: ScheduledJob[] = [{ pluginId: "tides", name: "refresh", cadence: { every: "hour", minute: 0 }, job }];
    const before = setup(db, first, jobs);
    await before.scheduler.start();
    before.scheduler.stop();
    // Down from 10:30 to 15:20: four hourly slots missed.
    const after = fakeTime("2026-06-01T15:20:00Z");
    const { scheduler } = setup(db, after, jobs);
    await scheduler.start();
    await scheduler.idle();
    expect(runs).toEqual(["2026-06-01T15:20:00.000Z"]);
    expect((await scheduler.list())[0]?.nextRunAt).toBe("2026-06-01T16:00:00.000Z");
    // A job seen for the first time has missed nothing.
    const fresh = recorder();
    const again = setup(db, fakeTime("2026-06-01T15:30:00Z"), [
      ...jobs,
      { pluginId: "tides", name: "new", cadence: { every: "hour", minute: 0 }, job: fresh.job },
    ]);
    await again.scheduler.start();
    await again.scheduler.idle();
    expect(fresh.runs).toEqual([]);
  });

  it("logs and stores a failure, and keeps running the job and the others", async () => {
    const db = await database();
    const clock = fakeTime("2026-06-01T10:30:00Z");
    const { runs, job } = recorder();
    let calls = 0;
    const flaky: Job = () => {
      calls++;
      if (calls === 1) throw new Error("upstream answered 503");
    };
    const { scheduler, logs } = setup(db, clock, [
      { pluginId: "tides", name: "flaky", cadence: { every: "hour", minute: 0 }, job: flaky },
      { pluginId: "moon", name: "steady", cadence: { every: "hour", minute: 0 }, job },
    ]);
    await scheduler.start();
    await clock.advance("2026-06-01T11:00:00Z");
    await scheduler.idle();
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: "error",
        message: "job failed",
        plugin: "tides",
        job: "flaky",
        error: { name: "Error" },
      }),
    );
    const flakyState = (await scheduler.list()).find((state) => state.name === "flaky");
    expect(flakyState).toMatchObject({ lastOutcome: "failed", lastError: "upstream answered 503" });
    await clock.advance("2026-06-01T12:00:00Z");
    await scheduler.idle();
    expect(calls).toBe(2);
    expect(runs).toHaveLength(2);
    expect((await scheduler.list()).find((state) => state.name === "flaky")).toMatchObject({
      lastOutcome: "ok",
      lastError: null,
    });
  });

  it("aborts running jobs and arms no timer once stopped", async () => {
    const db = await database();
    const clock = fakeTime("2026-06-01T10:30:00Z");
    let signal: AbortSignal | undefined;
    const { scheduler } = setup(db, clock, [
      {
        pluginId: "tides",
        name: "long",
        cadence: { every: "hour", minute: 0 },
        job: (run) => {
          signal = run.signal;
          return new Promise<void>((resolve) => run.signal.addEventListener("abort", () => resolve()));
        },
      },
    ]);
    await scheduler.start();
    await clock.advance("2026-06-01T11:00:00Z");
    expect(signal?.aborted).toBe(false);
    scheduler.stop();
    expect(signal?.aborted).toBe(true);
    await scheduler.idle();
    expect(clock.pending()).toEqual([]);
  });

  it("wakes at least hourly, and follows a new time zone", async () => {
    const db = await database();
    const clock = fakeTime("2026-06-01T10:30:00Z");
    let zone = "UTC";
    const { runs, job } = recorder();
    const { scheduler } = setup(
      db,
      clock,
      [{ pluginId: "tides", name: "daily", cadence: { every: "day", at: "06:00" }, job }],
      {
        timeZone: () => zone,
      },
    );
    await scheduler.start();
    expect(clock.pending()).toEqual(["2026-06-01T11:30:00.000Z"]);
    zone = "Europe/Rome";
    await scheduler.reschedule();
    expect((await scheduler.list())[0]?.nextRunAt).toBe("2026-06-02T04:00:00.000Z");
    await clock.advance("2026-06-02T05:00:00Z");
    await scheduler.idle();
    expect(runs).toEqual(["2026-06-02T04:00:00.000Z"]);
  });
});

describe("setCadence", () => {
  it("moves one job to its new cadence and leaves an unknown one alone", async () => {
    const db = await database();
    const clock = fakeTime("2026-06-01T10:30:00Z");
    const { runs, job } = recorder();
    const { scheduler } = setup(
      db,
      clock,
      [{ pluginId: "tansu", name: "backup", cadence: { every: "day", at: "03:00" }, job }],
      { timeZone: () => "UTC" },
    );
    await scheduler.start();
    expect((await scheduler.list())[0]?.nextRunAt).toBe("2026-06-02T03:00:00.000Z");
    await scheduler.setCadence("tansu", "backup", { every: "day", at: "11:00" });
    await scheduler.setCadence("tansu", "nothing", { every: "day", at: "12:00" });
    expect((await scheduler.list()).map((j) => [j.name, j.nextRunAt, j.cadence])).toEqual([
      ["backup", "2026-06-01T11:00:00.000Z", { every: "day", at: "11:00" }],
    ]);
    await clock.advance("2026-06-01T11:30:00Z");
    await scheduler.idle();
    expect(runs).toEqual(["2026-06-01T11:00:00.000Z"]);
  });
});

describe("a job that is off", () => {
  it("never runs nor shows, even when its stored run is past, until it gets a cadence", async () => {
    const db = await database();
    const { runs, job } = recorder();
    const first = fakeTime("2026-06-01T10:30:00Z");
    const daily = { pluginId: "tansu", name: "backup", cadence: { every: "day", at: "11:00" }, job } as const;
    const before = setup(db, first, [daily], { timeZone: () => "UTC" }).scheduler;
    await before.start();
    await before.setCadence("tansu", "backup", null);
    expect(await before.list()).toEqual([]);
    await first.advance("2026-06-02T12:00:00Z");
    expect(runs).toEqual([]);
    before.stop();

    // The next boot finds the run stored while the job was on.
    const clock = fakeTime("2026-06-03T10:30:00Z");
    const { scheduler } = setup(db, clock, [{ ...daily, cadence: null }], { timeZone: () => "UTC" });
    await scheduler.start();
    await scheduler.reschedule();
    await clock.advance("2026-06-04T12:00:00Z");
    await scheduler.idle();
    expect(runs).toEqual([]);
    await scheduler.setCadence("tansu", "backup", { every: "week", weekday: 1, at: "03:00" });
    expect((await scheduler.list())[0]?.nextRunAt).toBe("2026-06-08T03:00:00.000Z");
    await clock.advance("2026-06-08T04:00:00Z");
    await scheduler.idle();
    expect(runs).toEqual(["2026-06-08T03:00:00.000Z"]);
  });
});

describe("GET /api/_tansu/jobs", () => {
  const hasher: PasswordHasher = {
    hash: async (password) => `plain:${password}`,
    verify: async (password, encoded) => encoded === `plain:${password}`,
  };
  let server: Booted | undefined;
  afterEach(async () => {
    await server?.close();
  });

  it("lists every ready plugin's jobs for the admin", async () => {
    const base = mkdtempSync(join(tmpdir(), "tansu-jobs-"));
    const webRoot = join(base, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
    // The repository's toy plugins, as the image ships them.
    const standardPluginsDir = join(import.meta.dirname, "..", "..", "..", "plugins");
    server = await boot({ dataDir: join(base, "data"), webRoot, hasher, standardPluginsDir, log: () => {} });
    await createUser(server.database.db, hasher, { username: "root", password: "fifteen characters", role: "admin" });
    const login = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "fifteen characters" }),
    });
    const cookie = login.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const response = await server.app.request("/api/_tansu/jobs", { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const { jobs } = (await response.json()) as { jobs: { plugin: string; name: string; cadence: unknown }[] };
    expect(jobs.map(({ plugin, name, cadence }) => ({ plugin, name, cadence }))).toEqual([
      { plugin: "expenses", name: "recurring", cadence: { every: "month", day: 1, at: "00:05" } },
      { plugin: "google-sheets", name: "sync", cadence: { every: "hour", minute: 23 } },
      { plugin: "greeting-consumer", name: "tally", cadence: { every: "hour", minute: 0 } },
      { plugin: "yahoo-prices", name: "refresh", cadence: { every: "day", at: "23:30" } },
    ]);
  });
});
