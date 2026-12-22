import type { HostApi, RouteContext } from "@tansuhq/sdk";
import type { CategoryStore } from "./categories.ts";
import { type Body, invalidInput, isId, readBody, refuse, versioned } from "./http.ts";
import { readTransactionQuery, type TransactionStore } from "./transactions.ts";

const categoryEdit = ({ name, fixed }: Body) =>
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

    app.post("/transactions", async (c: RouteContext) => {
      const result = await store.add(await readBody(c));
      return "refused" in result ? refuse(c, result) : c.json(result, 201);
    });

    app.patch("/transactions", async (c: RouteContext) => {
      const body = await readBody(c);
      const row = versioned(body);
      if (!row) return invalidInput(c, VERSIONED);
      const result = await store.change(row, body);
      return "refused" in result ? refuse(c, result) : c.json(result);
    });

    app.delete("/transactions", async (c: RouteContext) => {
      const row = versioned(await readBody(c));
      if (!row) return invalidInput(c, VERSIONED);
      const result = await store.remove(row);
      return "refused" in result ? refuse(c, result) : c.json(result);
    });
  };
