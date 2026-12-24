import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { JobsPanel, JobsView } from "../src/settings/JobsPanel.tsx";
import {
  cadenceText,
  formatWhen,
  type JobState,
  type JobsAction,
  jobsByPlugin,
  jobsReducer,
  lastRunStatus,
  startJobs,
} from "../src/settings/jobs.ts";

const job = (over: Partial<JobState>): JobState => ({
  plugin: "tides",
  name: "refresh",
  cadence: { every: "hour", minute: 0 },
  running: false,
  nextRunAt: "2026-06-01T12:00:00.000Z",
  lastStartedAt: null,
  lastFinishedAt: null,
  lastOutcome: null,
  lastError: null,
  ...over,
});

const jobs: JobState[] = [
  job({ plugin: "moon", name: "phase", cadence: { every: "month", day: 31, at: "03:00" } }),
  job({
    name: "refresh",
    lastStartedAt: "2026-06-01T11:00:00.000Z",
    lastFinishedAt: "2026-06-01T11:00:02.000Z",
    lastOutcome: "failed",
    lastError: "upstream answered 503",
  }),
  job({ name: "tally", cadence: { every: "day", at: "06:30" }, running: true, lastOutcome: "ok" }),
];

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

describe("jobs", () => {
  it("says each cadence in words, with the minute padded", () => {
    expect(cadenceText({ every: "hour", minute: 5 }, "en")).toEqual({
      key: "settings.jobs.cadence.hour",
      values: { minute: "05" },
    });
    expect(cadenceText({ every: "day", at: "06:30" }, "en")).toEqual({
      key: "settings.jobs.cadence.day",
      values: { at: "06:30" },
    });
    const weekly = { every: "week", weekday: 7, at: "03:00" } as const;
    expect(cadenceText(weekly, "en")).toEqual({
      key: "settings.jobs.cadence.week",
      values: { weekday: "Sunday", at: "03:00" },
    });
    expect(cadenceText({ ...weekly, weekday: 1 }, "it").values.weekday).toBe("lunedì");
    expect(cadenceText({ every: "month", day: 31, at: "03:00" }, "en")).toEqual({
      key: "settings.jobs.cadence.month",
      values: { day: 31, at: "03:00" },
    });
  });

  it("groups jobs by plugin in the server's order, and names the last run's status", () => {
    expect(jobsByPlugin(jobs).map(({ plugin, jobs: list }) => [plugin, list.map((j) => j.name)])).toEqual([
      ["moon", ["phase"]],
      ["tides", ["refresh", "tally"]],
    ]);
    expect(jobs.map(lastRunStatus)).toEqual(["never", "failed", "running"]);
  });

  it("shows an instant in the instance's locale and time zone", () => {
    expect(formatWhen("2026-06-01T11:00:00.000Z", "it-IT", "Europe/Rome")).toBe("1 giu 2026, 13:00");
  });

  it("loads the list, and reports a refusal or a network failure by code", async () => {
    const seen: JobsAction[] = [];
    const answer =
      (body: unknown, status = 200) =>
      async () =>
        new Response(JSON.stringify(body), { status });
    await new Promise<void>((resolve) => {
      startJobs(answer({ jobs }), (action) => {
        seen.push(action);
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      startJobs(answer({ error: { code: "forbidden" } }, 403), (action) => {
        seen.push(action);
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      startJobs(
        async () => {
          throw new TypeError("offline");
        },
        (action) => {
          seen.push(action);
          resolve();
        },
      );
    });
    await new Promise<void>((resolve) => {
      startJobs(answer("not json at all"), (action) => {
        seen.push(action);
        resolve();
      });
    });
    expect(seen).toEqual([
      { type: "loaded", jobs },
      { type: "failed", code: "forbidden" },
      { type: "failed", code: "offline" },
      { type: "failed", code: "unknown" },
    ]);
    expect(jobsReducer({ phase: "loading" }, seen[0] as JobsAction)).toEqual({ phase: "ready", jobs });
    expect(jobsReducer({ phase: "loading" }, seen[1] as JobsAction)).toEqual({ phase: "failed", code: "forbidden" });
  });

  it("drops an answer that comes after the panel went away", async () => {
    const seen: JobsAction[] = [];
    let answer: (response: Response) => void = () => {};
    const stop = startJobs(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
      (action) => seen.push(action),
    );
    stop();
    answer(new Response(JSON.stringify({ jobs })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([]);
  });
});

describe("JobsView", () => {
  it("lists each plugin's jobs with cadence, last run and next run", async () => {
    const html = await render(<JobsView state={{ phase: "ready", jobs }} locale="en-GB" timeZone="Europe/Rome" />);
    expect([...html.matchAll(/<caption[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(["moon", "tides"]);
    expect(html).toContain("Every month on day 31 at 03:00");
    expect(html).toContain("Every hour at :00");
    expect(html).toContain("Every day at 06:30");
    expect(html).toContain("Not run yet");
    expect(html).toContain("Failed");
    expect(html).toContain("upstream answered 503");
    expect(html).toContain("Running");
    expect(html).toContain("1 Jun 2026, 13:00");
  });

  it("says when there are no jobs, while it loads, and when loading failed", async () => {
    expect(await render(<JobsView state={{ phase: "ready", jobs: [] }} locale="en" timeZone="UTC" />)).toContain(
      "No plugin schedules jobs.",
    );
    expect(await render(<JobsView state={{ phase: "loading" }} locale="en" timeZone="UTC" />)).toContain(
      'aria-busy="true"',
    );
    expect(
      await render(<JobsView state={{ phase: "failed", code: "forbidden" }} locale="en" timeZone="UTC" />, "it"),
    ).toContain("Impossibile caricare i job.");
  });

  it("renders the panel with its heading, loading at first", async () => {
    const html = await render(
      <JobsPanel
        instance={{ baseCurrency: "EUR", currencyExponent: 2, numberLocale: "it-IT", timeZone: "Europe/Rome" }}
      />,
      "it",
    );
    expect(html).toContain("Job pianificati");
    expect(html).toContain('aria-busy="true"');
  });
});
