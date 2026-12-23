import type { HostApi, RouteContext } from "./host-api.ts";

// What a plugin with editable rows needs to serve the shell's forms and
// tables (docs/plugin-api.md, Routes; docs/ui/declarative-spec.md). Rule 32
// keeps plugins from importing each other, so what they share lives here.

/** Why a write was refused: `fields` maps a form field to an i18n key. */
export type Refusal =
  | { refused: "invalid"; fields: Record<string, string> }
  | { refused: "stale" }
  | { refused: "missing" }
  | { refused: "read_only" };

/** Marks one field with a message, an i18n key such as `expenses:errors.amount`. */
export const invalid = (field: string, message: string): Refusal => ({
  refused: "invalid",
  fields: { [field]: message },
});

export type FormBody = Record<string, unknown>;

/** The JSON object a form sent, or an empty one when the body is anything else. */
export async function readBody(c: RouteContext): Promise<FormBody> {
  const body: unknown = await c.req.json().catch(() => null);
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as FormBody) : {};
}

/** True for what an `INTEGER PRIMARY KEY` or a `version` column holds. */
export const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

/** The row a write names, or null when `id` or `version` is not one. */
export const versioned = ({ id, version }: FormBody): { id: number; version: number } | null =>
  isId(id) && isId(version) ? { id, version } : null;

/** A 400: the request itself is wrong, which a form never sends. */
export const invalidInput = (c: RouteContext, message: string) =>
  c.json({ error: { code: "invalid_input", message } }, 400);

/** Answers a refusal in the shapes the shell's forms read. */
export function refuse(c: RouteContext, refusal: Refusal) {
  switch (refusal.refused) {
    case "invalid":
      return c.json(
        { error: { code: "validation", message: "some fields are not valid", fields: refusal.fields } },
        422,
      );
    case "stale":
      return c.json({ error: { code: "stale_version", message: "the row changed since it was read" } }, 409);
    case "read_only":
      return c.json(
        { error: { code: "read_only", message: "a connector wrote this row: change it at its source" } },
        409,
      );
    case "missing":
      return c.json({ error: { code: "not_found", message: "no such row" } }, 404);
  }
}

type App = Parameters<Parameters<HostApi["routes"]>[0]>[0];
type Row = { id: number; version: number };

/** Add, change and delete, for a store that reads a form's body itself. */
export function writeRoutes(
  app: App,
  path: string,
  store: {
    add(body: FormBody): Promise<{ id: number } | Refusal>;
    change(row: Row, body: FormBody): Promise<Row | Refusal>;
    remove(row: Row, body: FormBody): Promise<{ id: number } | Refusal>;
  },
): void {
  const answer = (c: RouteContext, result: object, status: 200 | 201 = 200) =>
    "refused" in result ? refuse(c, result as Refusal) : c.json(result, status);
  const onRow = (write: (row: Row, body: FormBody) => Promise<object>) => async (c: RouteContext) => {
    const body = await readBody(c);
    const row = versioned(body);
    return row ? answer(c, await write(row, body)) : invalidInput(c, "id and version are the row's");
  };
  app.post(path, async (c: RouteContext) => answer(c, await store.add(await readBody(c)), 201));
  app.patch(path, onRow(store.change));
  app.delete(path, onRow(store.remove));
}

/**
 * What makes two names the user gave the same: their text without outer
 * spaces, case or a difference in how accents are encoded.
 */
export const nameKey = (name: string): string => name.trim().normalize("NFC").toLowerCase();

/** Rows per statement: SQLite takes at most 32,766 values in one. */
const CHUNK = 500;

/** Splits rows into statements SQLite accepts, for tables of up to 65 columns. */
export function* chunks<T>(rows: readonly T[]): Generator<T[]> {
  for (let start = 0; start < rows.length; start += CHUNK) yield rows.slice(start, start + CHUNK);
}

const PAGE = 50;
const MAX_PAGE = 500;

/** A sortable column's type, which its cursors have to match. */
export type SortKind = "text" | "integer";

/** Where a page starts: the last row of the one before, as its sort value and its id. */
export type Cursor = [value: string | number, id: number];

export const writeCursor = (value: string | number, id: number): string => JSON.stringify([value, id]);

/** The cursor in `text`, or null when it is not one of a list sorted by a column of this kind. */
export function readCursor(text: string, kind: SortKind): Cursor | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || value.length !== 2 || !isId(value[1])) return null;
    const fits = kind === "integer" ? Number.isSafeInteger(value[0]) : typeof value[0] === "string";
    return fits ? (value as Cursor) : null;
  } catch {
    return null;
  }
}

export type PageQuery<S extends string> = {
  sort: S;
  direction: "asc" | "desc";
  limit: number;
  after: Cursor | null;
};

/**
 * The `sort`, `direction`, `limit` and `cursor` a table with `paging: "cursor"`
 * sends, checked; a string says what is wrong with them. Without a `sort` the
 * list is by `initial`, last first.
 */
export function readPageQuery<S extends string>(
  query: Record<string, string | undefined>,
  sorts: Readonly<Record<S, SortKind>>,
  initial: NoInfer<S>,
): PageQuery<S> | string {
  // A parameter left empty is one the user did not set.
  const sort = query.sort || initial;
  if (!Object.hasOwn(sorts, sort)) return `sort is one of ${Object.keys(sorts).join(", ")}`;
  const direction = query.direction || "desc";
  if (direction !== "asc" && direction !== "desc") return "direction is asc or desc";
  const limit = Number(query.limit || PAGE);
  if (!isId(limit) || limit > MAX_PAGE) return `limit is 1 to ${MAX_PAGE}`;
  const after = query.cursor ? readCursor(query.cursor, sorts[sort as S]) : null;
  if (query.cursor && !after) return "cursor is not one this list gave for this sort";
  return { sort: sort as S, direction, limit, after };
}
