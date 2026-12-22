import type { HostApi, RouteContext } from "@tansuhq/sdk";
import type { CategoryStore, Refusal } from "./categories.ts";

type Body = Record<string, unknown>;
const readBody = async (c: RouteContext): Promise<Body> => {
  const body: unknown = await c.req.json().catch(() => null);
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Body) : {};
};

const invalidInput = (c: RouteContext, message: string) => c.json({ error: { code: "invalid_input", message } }, 400);

/** A refusal in the shapes the shell's forms read (docs/ui/declarative-spec.md, form). */
function refuse(c: RouteContext, refusal: Refusal) {
  if (refusal.refused === "invalid")
    return c.json({ error: { code: "validation", message: "some fields are not valid", fields: refusal.fields } }, 422);
  if (refusal.refused === "stale")
    return c.json({ error: { code: "stale_version", message: "the row changed since it was read" } }, 409);
  return c.json({ error: { code: "not_found", message: "no such row" } }, 404);
}

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const versioned = ({ id, version }: Body) => (isId(id) && isId(version) ? { id, version } : null);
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
