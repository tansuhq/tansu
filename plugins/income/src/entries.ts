import { MonthSchema } from "@tansuhq/contracts";
import {
  type FormBody,
  type HostApi,
  isId,
  type PageQuery,
  type Refusal,
  readPageQuery,
  type SortKind,
  writeCursor,
} from "@tansuhq/sdk";
import { and, asc, desc, eq, gte, isNull, lte, type SQL, sql } from "drizzle-orm";
import { entries, sources } from "./schema.ts";
import type { SourceStore } from "./sources.ts";

// What each sortable column orders by; rows with equal values go by id,
// which makes the order total.
const SORTS = {
  month: sql<string>`${entries.month}`,
  amount: sql<number>`${entries.amount}`.mapWith(Number),
  source: sql<string>`${sources.nameKey}`,
};
type Sort = keyof typeof SORTS;
const SORT_KINDS: Record<Sort, SortKind> = { month: "text", amount: "integer", source: "text" };

export type EntryQuery = PageQuery<Sort> & {
  from: string | null;
  to: string | null;
  sourceId: number | null;
};

export const isMonth = (value: unknown): value is string => MonthSchema.safeParse(value).success;

/** The query string of `GET /entries`, checked; a string says what is wrong with it. */
export function readEntryQuery(query: Record<string, string | undefined>): EntryQuery | string {
  // A filter left empty is one the user did not set.
  const given = (name: string) => query[name] || null;
  const [from, to] = [given("from"), given("to")];
  if (![from, to].every((month) => month === null || isMonth(month))) return "from and to are YYYY-MM months";
  const source = given("sourceId");
  const sourceId = source === null ? null : Number(source);
  if (sourceId !== null && !isId(sourceId)) return "sourceId is a source's id";
  const page = readPageQuery(query, SORT_KINDS, "month");
  if (typeof page === "string") return page;
  return { from, to, sourceId, ...page };
}

type Versioned = { id: number; version: number };
type Values = { month: string; sourceId: number; amount: number };

/** `changed` hears the months each write touched. */
export function entryStore(
  { db }: Pick<HostApi, "db">,
  { find: findSource }: SourceStore,
  changed: (months: string[]) => void,
) {
  /** The body of a write as a row's values, or every field that is wrong with it. */
  const readValues = async ({ month, sourceId, amount }: FormBody): Promise<Values | Refusal> => {
    const fields: Record<string, string> = {};
    if (!isMonth(month)) fields.month = "income:errors.month";
    if (!Number.isSafeInteger(amount)) fields.amount = "income:errors.amount";
    if (!isId(sourceId) || !(await findSource(sourceId))) fields.sourceId = "income:errors.source";
    if (Object.keys(fields).length > 0) return { refused: "invalid", fields };
    return { month, sourceId, amount } as Values;
  };

  /** The row a write names, if it is there, at that version and entered by hand. */
  const editable = async ({ id, version }: Versioned) => {
    const [row] = await db.select().from(entries).where(eq(entries.id, id)).limit(1);
    if (!row) return { refused: "missing" } as const;
    if (row.connector !== null) return { refused: "read_only" } as const;
    return row.version === version ? row : ({ refused: "stale" } as const);
  };
  const at = ({ id, version }: Versioned) =>
    and(eq(entries.id, id), eq(entries.version, version), isNull(entries.connector));

  return {
    async list({ from, to, sourceId, sort, direction, limit, after }: EntryQuery) {
      const by = SORTS[sort];
      const [order, compare] = direction === "asc" ? [asc, sql.raw(">")] : [desc, sql.raw("<")];
      const where: (SQL | undefined)[] = [
        from === null ? undefined : gte(entries.month, from),
        to === null ? undefined : lte(entries.month, to),
        sourceId === null ? undefined : eq(entries.sourceId, sourceId),
        after === null ? undefined : sql`(${by}, ${entries.id}) ${compare} (${after[0]}, ${after[1]})`,
      ];
      const found = await db
        .select({
          id: entries.id,
          version: entries.version,
          month: entries.month,
          amount: entries.amount,
          sourceId: entries.sourceId,
          source: sources.name,
          connector: entries.connector,
          sortValue: by,
        })
        .from(entries)
        .innerJoin(sources, eq(sources.id, entries.sourceId))
        .where(and(...where))
        .orderBy(order(by), order(entries.id))
        .limit(limit + 1);
      const page = found.slice(0, limit);
      const last = found.length > limit ? page.at(-1) : undefined;
      return {
        // A `sourceUrl` makes the table's row read-only; one that is not a
        // web address shows no link (docs/ui/declarative-spec.md, table).
        rows: page.map(({ sortValue, connector, ...row }) =>
          connector === null ? row : { ...row, sourceUrl: connector },
        ),
        nextCursor: last ? writeCursor(last.sortValue, last.id) : null,
      };
    },

    async add(body: FormBody): Promise<{ id: number } | Refusal> {
      const values = await readValues(body);
      if ("refused" in values) return values;
      const [row] = await db.insert(entries).values(values).returning({ id: entries.id });
      changed([values.month]);
      return row as { id: number };
    },

    async change(target: Versioned, body: FormBody): Promise<Versioned | Refusal> {
      const current = await editable(target);
      if ("refused" in current) return current;
      const values = await readValues(body);
      if ("refused" in values) return values;
      const written = await db
        .update(entries)
        .set({ ...values, version: target.version + 1 })
        .where(at(target))
        .returning({ id: entries.id, version: entries.version });
      if (!written[0]) return { refused: "stale" };
      changed([...new Set([current.month, values.month])].sort());
      return written[0];
    },

    async remove(target: Versioned): Promise<{ id: number } | Refusal> {
      const current = await editable(target);
      if ("refused" in current) return current;
      const removed = await db.delete(entries).where(at(target)).returning({ id: entries.id });
      if (!removed[0]) return { refused: "stale" };
      changed([current.month]);
      return removed[0];
    },
  };
}
export type EntryStore = ReturnType<typeof entryStore>;
