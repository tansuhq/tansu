import {
  type FormBody,
  type HostApi,
  invalidInput,
  isId,
  type Refusal,
  type RouteContext,
  readBody,
  refuse,
  versioned,
} from "@tansuhq/sdk";
import type { CategoryStore } from "./categories.ts";
import { incomeFlow } from "./flow.ts";
import { lastMonth, lastYearSeries, thisMonth } from "./last-year.ts";
import { monthlyChart } from "./monthly.ts";
import { categoryPie, type Pareto, pareto, paretoChart, readParetoQuery } from "./pareto.ts";
import type { RecurringStore } from "./recurring.ts";
import { readTransactionQuery, type TransactionStore } from "./transactions.ts";

const categoryEdit = ({ name, fixed }: FormBody) =>
  typeof name === "string" && (typeof fixed === "boolean" || fixed === undefined)
    ? { name, fixed: fixed ?? false }
    : null;
const EDIT = "name is a string and fixed a boolean";
const VERSIONED = "id and version are the row's";

/** /categories: the list, a select's options, and their add, change and delete. */
export const categoryRoutes =
  (store: CategoryStore): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/categories", async (c) => c.json({ rows: await store.list() }));
    app.get("/categories/options", async (c) =>
      c.json((await store.list()).map(({ id, name }) => ({ value: id, label: name }))),
    );

    app.post("/categories", async (c: RouteContext) => {
      const edit = categoryEdit(await readBody(c));
      if (!edit) return invalidInput(c, EDIT);
      const result = await store.add(edit);
      return "refused" in result ? refuse(c, result) : c.json(result, 201);
    });

    app.patch("/categories", async (c: RouteContext) => {
      const body = await readBody(c);
      const row = versioned(body);
      const edit = categoryEdit(body);
      if (!row || !edit) return invalidInput(c, `${VERSIONED}; ${EDIT}`);
      const result = await store.change({ ...row, ...edit });
      return "refused" in result ? refuse(c, result) : c.json(result);
    });

    app.delete("/categories", async (c: RouteContext) => {
      const body = await readBody(c);
      const row = versioned(body);
      const moveTo = body.moveTo ?? null;
      if (!row || (moveTo !== null && !isId(moveTo))) return invalidInput(c, `${VERSIONED}; moveTo is a category's id`);
      const result = await store.remove({ ...row, moveTo });
      return "refused" in result ? refuse(c, result) : c.json(result);
    });
  };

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
    remove(row: Row): Outcome<{ id: number }>;
  },
) {
  app.post(path, async (c: RouteContext) => {
    const result = await store.add(await readBody(c));
    return "refused" in result ? refuse(c, result) : c.json(result, 201);
  });

  app.patch(path, async (c: RouteContext) => {
    const body = await readBody(c);
    const row = versioned(body);
    if (!row) return invalidInput(c, VERSIONED);
    const result = await store.change(row, body);
    return "refused" in result ? refuse(c, result) : c.json(result);
  });

  app.delete(path, async (c: RouteContext) => {
    const row = versioned(await readBody(c));
    if (!row) return invalidInput(c, VERSIONED);
    const result = await store.remove(row);
    return "refused" in result ? refuse(c, result) : c.json(result);
  });
}

/** /transactions: the log, one page at a time, and an expense's add, change and delete. */
export const transactionRoutes =
  (store: TransactionStore): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/transactions", async (c) => {
      const query = readTransactionQuery(c.req.query());
      if (typeof query === "string") return invalidInput(c, query);
      const { rows, nextCursor } = await store.list(query);
      return c.json({
        // A `sourceUrl` makes the table's row read-only; one that is not a
        // web address shows no link (docs/ui/declarative-spec.md, table).
        rows: rows.map(({ source, externalId, ...row }) => (source === null ? row : { ...row, sourceUrl: source })),
        nextCursor,
      });
    });

    writeRoutes(app, "/transactions", store);
  };

/** /recurring: the templates that write an expense each month. */
export const recurringRoutes =
  (store: RecurringStore): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/recurring", async (c) => c.json({ rows: await store.list() }));
    writeRoutes(app, "/recurring", store);
  };

/** The analyses, computed on each request: what they read is a household's, so small. */
export const analysisRoutes =
  (api: Pick<HostApi, "db" | "clock" | "contracts" | "instance">): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    const withPareto =
      (shape: (result: Pareto) => object, fixed: object = {}) =>
      async (c: RouteContext) => {
        const query = readParetoQuery({ ...c.req.query(), ...fixed }, api.clock.month());
        return typeof query === "string" ? invalidInput(c, query) : c.json(shape(await pareto(api, query)));
      };
    app.get(
      "/pareto",
      withPareto((result) => result),
    );
    app.get("/chart/pareto", withPareto(paretoChart));
    app.get("/chart/by-category", withPareto(categoryPie, { by: "category", limit: "200" }));

    app.get("/kpi/this-month", async (c) => c.json(await thisMonth(api)));
    app.get("/kpi/last-month", async (c) => c.json(await lastMonth(api)));
    for (const [path, chart] of [
      ["/series/monthly", monthlyChart],
      ["/series/last-year", lastYearSeries],
      ["/chart/income-flow", incomeFlow],
    ] as const)
      app.get(path, async (c) => {
        const data = await chart(api, c.req.query());
        return typeof data === "string" ? invalidInput(c, data) : c.json(data);
      });
  };
