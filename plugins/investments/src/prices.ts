import { IsoDateSchema, PricePointSchema } from "@tansuhq/contracts";
import {
  type FormBody,
  type HostApi,
  invalid,
  isId,
  type PageQuery,
  type Refusal,
  readPageQuery,
  type SortKind,
  writeCursor,
} from "@tansuhq/sdk";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { type Filter, monthOf, passes, readFilter } from "./filter.ts";
import type { InstrumentStore } from "./instruments.ts";
import { instruments, prices } from "./schema.ts";

// Prices typed by the user, in the instance's base currency.

const SORTS = { date: sql<string>`${prices.date}`, instrument: sql<string>`lower(${instruments.name})` };
type Sort = keyof typeof SORTS;
const SORT_KINDS: Record<Sort, SortKind> = { date: "text", instrument: "text" };
export type PriceQuery = PageQuery<Sort> & Filter;

/** The query string of `GET /prices`, checked; a string says what is wrong with it. */
export function readPriceQuery(query: Record<string, string | undefined>): PriceQuery | string {
  const page = readPageQuery(query, SORT_KINDS, "date");
  if (typeof page === "string") return page;
  const filter = readFilter(query);
  return typeof filter === "string" ? filter : { ...page, ...filter };
}

export const MAX_PRICE = 1e12;
export const isPrice = (value: unknown): value is number =>
  PricePointSchema.shape.close.max(MAX_PRICE).safeParse(value).success;

type Versioned = { id: number; version: number };
type Values = Pick<typeof prices.$inferSelect, "instrumentId" | "date" | "price">;

export type PriceStore = ReturnType<typeof priceStore>;

/** `changed` hears the months each write touched. */
export function priceStore(
  { db, clock }: Pick<HostApi, "db" | "clock">,
  { find: findInstrument }: Pick<InstrumentStore, "find">,
  changed: (months: string[]) => void,
) {
  const find = async (id: number) => (await db.select().from(prices).where(eq(prices.id, id)).limit(1))[0];

  /** The body of a write as a row's values, or every field that is wrong with it. */
  const readValues = async (body: FormBody, except = 0): Promise<Values | Refusal> => {
    const { instrumentId, date, price } = body;
    const fields: Record<string, string> = {};
    if (!IsoDateSchema.safeParse(date).success) fields.date = "investments:errors.date";
    else if ((date as string) > clock.today()) fields.date = "investments:errors.dateAhead";
    if (!isPrice(price)) fields.price = "investments:errors.price";
    if (!isId(instrumentId) || !(await findInstrument(instrumentId)))
      fields.instrumentId = "investments:errors.instrument";
    if (Object.keys(fields).length > 0) return { refused: "invalid", fields };
    const values = { instrumentId, date, price } as Values;
    const taken = await db
      .select({ id: prices.id })
      .from(prices)
      .where(and(eq(prices.instrumentId, values.instrumentId), eq(prices.date, values.date), ne(prices.id, except)))
      .limit(1);
    return taken.length > 0 ? invalid("date", "investments:errors.dateTaken") : values;
  };
  const at = ({ id, version }: Versioned) => and(eq(prices.id, id), eq(prices.version, version));

  return {
    async list({ sort, direction, limit, after, ...filter }: PriceQuery) {
      const by = SORTS[sort];
      const [order, compare] = direction === "asc" ? [asc, sql.raw(">")] : [desc, sql.raw("<")];
      const found = await db
        .select({
          id: prices.id,
          version: prices.version,
          date: prices.date,
          price: prices.price,
          instrumentId: prices.instrumentId,
          instrument: instruments.name,
          sortValue: by,
        })
        .from(prices)
        .innerJoin(instruments, eq(instruments.id, prices.instrumentId))
        .where(
          and(
            ...passes(prices, filter),
            after === null ? undefined : sql`(${by}, ${prices.id}) ${compare} (${after[0]}, ${after[1]})`,
          ),
        )
        .orderBy(order(by), order(prices.id))
        .limit(limit + 1);
      const page = found.slice(0, limit);
      const last = found.length > limit ? page.at(-1) : undefined;
      return {
        rows: page.map(({ sortValue: _by, ...row }) => row),
        nextCursor: last ? writeCursor(last.sortValue, last.id) : null,
      };
    },

    async add(body: FormBody): Promise<{ id: number } | Refusal> {
      const values = await readValues(body);
      if ("refused" in values) return values;
      const [row] = await db.insert(prices).values(values).returning({ id: prices.id });
      changed([monthOf(values)]);
      return row as { id: number };
    },

    async change(target: Versioned, body: FormBody): Promise<Versioned | Refusal> {
      const current = await find(target.id);
      if (!current) return { refused: "missing" };
      const values = await readValues(body, target.id);
      if ("refused" in values) return values;
      const [written] = await db
        .update(prices)
        .set({ ...values, version: target.version + 1 })
        .where(at(target))
        .returning({ id: prices.id, version: prices.version });
      if (!written) return { refused: "stale" };
      changed([...new Set([monthOf(current), monthOf(values)])].sort());
      return written;
    },

    async remove(target: Versioned): Promise<{ id: number } | Refusal> {
      const current = await find(target.id);
      if (!current) return { refused: "missing" };
      const [removed] = await db.delete(prices).where(at(target)).returning({ id: prices.id });
      if (!removed) return { refused: "stale" };
      changed([monthOf(current)]);
      return removed;
    },
  };
}
