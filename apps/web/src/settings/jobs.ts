// Settings → Plugins → Scheduled jobs (M2-12): what each plugin's jobs run
// on, how their last run went and when the next one is, read from
// /api/_tansu/jobs. Pure, so the view only renders.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type JobCadence =
  | { every: "hour"; minute: number }
  | { every: "day"; at: string }
  | { every: "week"; weekday: number; at: string }
  | { every: "month"; day: number; at: string };

export type JobState = {
  plugin: string;
  name: string;
  cadence: JobCadence;
  running: boolean;
  nextRunAt: string;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastOutcome: "ok" | "failed" | null;
  lastError: string | null;
};

export type JobsState = { phase: "loading" } | { phase: "failed"; code: string } | { phase: "ready"; jobs: JobState[] };

export type JobsAction = { type: "loaded"; jobs: JobState[] } | { type: "failed"; code: string };

export function jobsReducer(_state: JobsState, action: JobsAction): JobsState {
  return action.type === "loaded" ? { phase: "ready", jobs: action.jobs } : { phase: "failed", code: action.code };
}

const READ = { credentials: "same-origin" as const, headers: { accept: "application/json" } };

/** Loads the jobs once and reports to `dispatch`; returns the cleanup for an effect. */
export function startJobs(fetch: Fetch, dispatch: (action: JobsAction) => void): () => void {
  let live = true;
  void (async () => {
    let action: JobsAction;
    try {
      const response = await fetch("/api/_tansu/jobs", READ);
      const body = (await response.json().catch(() => ({}))) as { jobs?: JobState[]; error?: { code?: string } };
      action =
        response.ok && Array.isArray(body.jobs)
          ? { type: "loaded", jobs: body.jobs }
          : { type: "failed", code: body.error?.code ?? "unknown" };
    } catch {
      action = { type: "failed", code: "offline" };
    }
    if (live) dispatch(action);
  })();
  return () => {
    live = false;
  };
}

/** The jobs grouped by plugin, plugins and jobs in the server's order. */
export function jobsByPlugin(jobs: readonly JobState[]): { plugin: string; jobs: JobState[] }[] {
  const groups = new Map<string, JobState[]>();
  for (const job of jobs) groups.set(job.plugin, [...(groups.get(job.plugin) ?? []), job]);
  return [...groups].map(([plugin, list]) => ({ plugin, jobs: list }));
}

/** A weekday's name, 1 Monday to 7 Sunday. */
const weekdayName = (weekday: number, language: string) =>
  // 1 January 2024 was a Monday.
  new Intl.DateTimeFormat(language, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, weekday)));

/** The i18n key and values that say a cadence in words, in `language`. */
export function cadenceText(
  cadence: JobCadence,
  language: string,
): { key: string; values: Record<string, string | number> } {
  if (cadence.every === "hour")
    return { key: "settings.jobs.cadence.hour", values: { minute: String(cadence.minute).padStart(2, "0") } };
  if (cadence.every === "day") return { key: "settings.jobs.cadence.day", values: { at: cadence.at } };
  if (cadence.every === "week")
    return {
      key: "settings.jobs.cadence.week",
      values: { weekday: weekdayName(cadence.weekday, language), at: cadence.at },
    };
  return { key: "settings.jobs.cadence.month", values: { day: cadence.day, at: cadence.at } };
}

/** How the last run went, as a status key: running now, never run, or its outcome. */
export function lastRunStatus(job: JobState): "running" | "never" | "ok" | "failed" {
  if (job.running) return "running";
  return job.lastOutcome ?? "never";
}

/** An instant as the instance shows dates and times: its locale and time zone. */
export function formatWhen(iso: string, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}
