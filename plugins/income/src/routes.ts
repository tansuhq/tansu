import {
  type FormBody,
  type HostApi,
  invalidInput,
  type Refusal,
  type RouteContext,
  readBody,
  refuse,
  versioned,
} from "@tansuhq/sdk";
import { lastMonth, monthlyByKind } from "./charts.ts";
import { type EntryStore, readEntryQuery } from "./entries.ts";
import type { SourceStore } from "./sources.ts";

type App = Parameters<Parameters<HostApi["routes"]>[0]>[0];
type Outcome<T> = Promise<T | Refusal>;
type Row = { id: number; version: number };

/** Add, change and delete, for a store that reads a form's body itself. */
function writeRoutes(
  app: App,
  path: string,
  store: {
    add(body: FormBody): Outcome<{ id: number }>;
    change(row: Row, body: FormBody): Outcome<Row>;
    remove(row: Row, body: FormBody): Outcome<{ id: number }>;
  },
) {
  const answer = (c: RouteContext, result: object | Refusal, status: 200 | 201 = 200) =>
    "refused" in result ? refuse(c, result) : c.json(result, status);
  const onRow = (write: (row: Row, body: FormBody) => Outcome<object>) => async (c: RouteContext) => {
    const body = await readBody(c);
    const row = versioned(body);
    return row ? answer(c, await write(row, body)) : invalidInput(c, "id and version are the row's");
  };
  app.post(path, async (c: RouteContext) => answer(c, await store.add(await readBody(c)), 201));
  app.patch(path, onRow(store.change));
  app.delete(path, onRow(store.remove));
}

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
