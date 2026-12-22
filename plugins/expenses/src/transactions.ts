import { IsoDateSchema, MonthSchema } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { and, asc, desc, eq, gte, isNull, lte, type SQL, sql } from "drizzle-orm";
import type { CategoryStore } from "./categories.ts";
import { type Body, isId, type Refusal } from "./http.ts";
import { categories, transactions } from "./schema.ts";

const PAGE = 50;
const MAX_PAGE = 500;
const MAX_TEXT = { merchant: 200, description: 1000 };

// What each sortable column orders by. Never NULL, so a cursor can always
// compare; rows with equal values go by id, which makes the order total.
const SORTS = {
  date: sql<string>`${transactions.date}`,
  amount: sql<number>`${transactions.amount}`.mapWith(Number),
  category: sql<string>`${categories.nameKey}`,
  merchant: sql<string>`lower(coalesce(${transactions.merchant}, ''))`,
};
type Sort = keyof typeof SORTS;

export type TransactionQuery = {
  sort: Sort;
  direction: "asc" | "desc";
  limit: number;
  /** The last row of the page before: its sort value and its id. */
  after: [string | number, number] | null;
  from: string | null;
  to: string | null;
  categoryId: number | null;
  /** The exact name, as stored. */
  merchant: string | null;
};

/** The cursor of a page sorted by `sort`, or null when it is not one. */
export const readCursor = (cursor: string, sort: Sort): TransactionQuery["after"] => {
  try {
    const value: unknown = JSON.parse(cursor);
    if (!Array.isArray(value) || value.length !== 2 || !isId(value[1])) return null;
    const fits = sort === "amount" ? Number.isSafeInteger(value[0]) : typeof value[0] === "string";
    return fits ? (value as [string | number, number]) : null;
  } catch {
    return null;
  }
};

/** The query string of `GET /transactions`, checked; a string says what is wrong with it. */
export function readTransactionQuery(query: Record<string, string | undefined>): TransactionQuery | string {
  // A filter left empty is one the user did not set.
  const given = (name: string) => query[name] || null;
  const sort = given("sort") ?? "date";
  if (!Object.hasOwn(SORTS, sort)) return `sort is one of ${Object.keys(SORTS).join(", ")}`;
  const direction = given("direction") ?? "desc";
  if (direction !== "asc" && direction !== "desc") return "direction is asc or desc";
  const limit = Number(given("limit") ?? PAGE);
  if (!isId(limit) || limit > MAX_PAGE) return `limit is 1 to ${MAX_PAGE}`;
  const cursor = given("cursor");
  const after = cursor === null ? null : readCursor(cursor, sort as Sort);
  if (cursor !== null && after === null) return "cursor is not one this list gave for this sort";
  const [from, to] = [given("from"), given("to")];
  for (const month of [from, to])
    if (month !== null && !MonthSchema.safeParse(month).success) return "from and to are YYYY-MM months";
  const category = given("categoryId");
  const categoryId = category === null ? null : Number(category);
  if (categoryId !== null && !isId(categoryId)) return "categoryId is a category's id";
  return { sort: sort as Sort, direction, limit, after, from, to, categoryId, merchant: null };
}

type Values = Pick<
  typeof transactions.$inferSelect,
  "date" | "precision" | "amount" | "categoryId" | "merchant" | "description"
>;
type Versioned = { id: number; version: number };

export type TransactionStore = ReturnType<typeof transactionStore>;

/** `changed` hears the months each write touched. */
export function transactionStore(
  { db }: Pick<HostApi, "db">,
  { ready, find: findCategory }: CategoryStore,
  changed: (months: string[]) => void,
) {
  const find = async (id: number) => (await db.select().from(transactions).where(eq(transactions.id, id)).limit(1))[0];

  /** The body of a write as a row's values, or every field that is wrong with it. */
  const readValues = async (body: Body, current?: Values): Promise<{ values: Values } | Refusal> => {
    const { date, amount, categoryId } = body;
    const fields: Record<string, string> = {};
    const refuseField = (field: string, key: string) => Object.assign(fields, { [field]: `expenses:errors.${key}` });
    const text = (field: "merchant" | "description") => {
      const value = body[field] ?? "";
      if (typeof value !== "string" || value.trim().length > MAX_TEXT[field]) refuseField(field, field);
      return typeof value === "string" ? value.trim() || null : null;
    };
    if (!IsoDateSchema.safeParse(date).success) refuseField("date", "date");
    if (!Number.isSafeInteger(amount)) refuseField("amount", "amount");
    if (!isId(categoryId) || !(await findCategory(categoryId))) refuseField("categoryId", "category");
    const values = {
      date: date as string,
      // The form has no field for it: a date left as it was keeps its precision.
      precision: current && current.date === date ? current.precision : "day",
      amount: amount as number,
      categoryId: categoryId as number,
      merchant: text("merchant"),
      description: text("description"),
    } satisfies Values;
    return Object.keys(fields).length > 0 ? { refused: "invalid", fields } : { values };
  };

  /** The row a write names, if it is there, at that version and entered by hand. */
  const editable = async ({ id, version }: Versioned) => {
    const row = await find(id);
    if (!row) return { refused: "missing" } as const;
    if (row.source !== null) return { refused: "read_only" } as const;
    return row.version === version ? row : ({ refused: "stale" } as const);
  };
  const at = ({ id, version }: Versioned) =>
    and(eq(transactions.id, id), eq(transactions.version, version), isNull(transactions.source));

  return {
    async list({ sort, direction, limit, after, from, to, categoryId, merchant }: TransactionQuery) {
      await ready();
      const by = SORTS[sort];
      const [order, compare] = direction === "asc" ? [asc, sql.raw(">")] : [desc, sql.raw("<")];
      const where: (SQL | undefined)[] = [
        from === null ? undefined : gte(transactions.date, `${from}-01`),
        to === null ? undefined : lte(transactions.date, `${to}-31`),
        categoryId === null ? undefined : eq(transactions.categoryId, categoryId),
        merchant === null ? undefined : eq(transactions.merchant, merchant),
        after === null ? undefined : sql`(${by}, ${transactions.id}) ${compare} (${after[0]}, ${after[1]})`,
      ];
      const found = await db
        .select({
          id: transactions.id,
          version: transactions.version,
          date: transactions.date,
          precision: transactions.precision,
          amount: transactions.amount,
          categoryId: transactions.categoryId,
          category: categories.name,
          merchant: transactions.merchant,
          description: transactions.description,
          source: transactions.source,
          externalId: transactions.externalId,
          sortValue: by,
        })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .where(and(...where))
        .orderBy(order(by), order(transactions.id))
        .limit(limit + 1);
      const page = found.slice(0, limit);
      const last = found.length > limit ? page.at(-1) : undefined;
      return {
        rows: page.map(({ sortValue, ...row }) => row),
        nextCursor: last ? JSON.stringify([last.sortValue, last.id]) : null,
      };
    },

    async add(body: Body): Promise<{ id: number } | Refusal> {
      await ready();
      const read = await readValues(body);
      if ("refused" in read) return read;
      const [row] = await db.insert(transactions).values(read.values).returning({ id: transactions.id });
      changed([read.values.date.slice(0, 7)]);
      return row as { id: number };
    },

    async change(target: Versioned, body: Body): Promise<Versioned | Refusal> {
      await ready();
      const current = await editable(target);
      if ("refused" in current) return current;
      const read = await readValues(body, current);
      if ("refused" in read) return read;
      const written = await db
        .update(transactions)
        .set({ ...read.values, version: target.version + 1 })
        .where(at(target))
        .returning({ id: transactions.id, version: transactions.version });
      if (!written[0]) return { refused: "stale" };
      changed([...new Set([current.date.slice(0, 7), read.values.date.slice(0, 7)])].sort());
      return written[0];
    },

    async remove(target: Versioned): Promise<{ id: number } | Refusal> {
      await ready();
      const current = await editable(target);
      if ("refused" in current) return current;
      const removed = await db.delete(transactions).where(at(target)).returning({ id: transactions.id });
      if (!removed[0]) return { refused: "stale" };
      changed([current.date.slice(0, 7)]);
      return removed[0];
    },
  };
}
