import { type HostApi, invalidInput, writeRoutes } from "@tansuhq/sdk";
import { lastMonth, monthlyByKind } from "./charts.ts";
import { type EntryStore, readEntryQuery } from "./entries.ts";
import type { SourceStore } from "./sources.ts";

/** /sources and /entries: lists, a select's options, and add, change and delete. */
export const incomeRoutes =
  (sources: SourceStore, entries: EntryStore): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/sources", async (c) => c.json({ rows: await sources.list() }));
    app.get("/sources/options", async (c) =>
      c.json((await sources.list()).map(({ id, name }) => ({ value: id, label: name }))),
    );
    writeRoutes(app, "/sources", sources);

    app.get("/entries", async (c) => {
      const query = readEntryQuery(c.req.query());
      return typeof query === "string" ? invalidInput(c, query) : c.json(await entries.list(query));
    });
    writeRoutes(app, "/entries", entries);
  };

/** What the chart and the KPI show. */
export const chartRoutes =
  (api: Pick<HostApi, "db" | "clock">): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/kpi/last-month", async (c) => c.json(await lastMonth(api)));
    app.get("/series/monthly", async (c) => {
      const chart = await monthlyByKind(api, c.req.query());
      return typeof chart === "string" ? invalidInput(c, chart) : c.json(chart);
    });
  };
