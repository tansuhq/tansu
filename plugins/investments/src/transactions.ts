import {
  InvestmentKindSchema,
  InvestmentRowSchema,
  IsoDateSchema,
  MonthSchema,
  NonNegativeMoneySchema,
} from "@tansuhq/contracts";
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
import { and, asc, desc, eq, gte, isNull, lte, ne, type SQL, sql } from "drizzle-orm";
import type { InstrumentStore } from "./instruments.ts";
import { shortfall } from "./position.ts";
import { instruments, transactions } from "./schema.ts";

// What each sortable column orders by. Never NULL, so a cursor can always
// compare; rows with equal values go by id, which makes the order total.
const SORTS = {
  date: sql<string>`${transactions.date}`,
  amount: sql<number>`${transactions.amount}`.mapWith(Number),
  instrument: sql<string>`lower(${instruments.name})`,
};
type Sort = keyof typeof SORTS;
const SORT_KINDS: Record<Sort, SortKind> = { date: "text", amount: "integer", instrument: "text" };

export type TransactionQuery = PageQuery<Sort> & {
  from: string | null;
  to: string | null;
  instrumentId: number | null;
};

const isMonth = (value: unknown) => MonthSchema.safeParse(value).success;

/** The query string of `GET /transactions`, checked; a string says what is wrong with it. */
export function readTransactionQuery(query: Record<string, string | undefined>): TransactionQuery | string {
  const page = readPageQuery(query, SORT_KINDS, "date");
  if (typeof page === "string") return page;
  // A filter left empty is one the user did not set.
  const given = (name: string) => query[name] || null;
  const [from, to, instrument] = [given("from"), given("to"), given("instrumentId")];
  if (![from, to].every((month) => month === null || isMonth(month))) return "from and to are YYYY-MM months";
  const instrumentId = instrument === null ? null : Number(instrument);
  if (instrumentId !== null && !isId(instrumentId)) return "instrumentId is an instrument's id";
  return { ...page, from, to, instrumentId };
}

type Versioned = { id: number; version: number };
type Values = Pick<typeof transactions.$inferSelect, "instrumentId" | "date" | "kind" | "quantity" | "amount" | "fees">;

export type TransactionStore = ReturnType<typeof transactionStore>;

export function transactionStore(
  { db, clock, transaction }: Pick<HostApi, "db" | "clock" | "transaction">,
  { find: findInstrument }: InstrumentStore,
) {
  /** The body of a write as a row's values, or every field that is wrong with it. */
  const readValues = async (body: FormBody): Promise<Values | Refusal> => {
    const { instrumentId, date, kind, amount } = body;
    const [quantity, fees] = [body.quantity ?? 0, body.fees ?? 0];
    const fields: Record<string, string> = {};
    if (!IsoDateSchema.safeParse(date).success) fields.date = "investments:errors.date";
    // What is on record happened: a plan is not a transaction.
    else if ((date as string) > clock.today()) fields.date = "investments:errors.dateAhead";
    const knownKind = InvestmentKindSchema.safeParse(kind);
    if (!knownKind.success) fields.kind = "investments:errors.kind";
    const trades = knownKind.data === "buy" || knownKind.data === "sell";
    if (!InvestmentRowSchema.shape.quantity.safeParse(quantity).success || (trades && quantity === 0))
      fields.quantity = "investments:errors.quantity";
    else if (knownKind.success && !trades && quantity !== 0) fields.quantity = "investments:errors.noUnits";
    if (!NonNegativeMoneySchema.safeParse(amount).success) fields.amount = "investments:errors.amount";
    if (!NonNegativeMoneySchema.safeParse(fees).success) fields.fees = "investments:errors.fees";
    if (!isId(instrumentId) || !(await findInstrument(instrumentId)))
      fields.instrumentId = "investments:errors.instrument";
    if (Object.keys(fields).length > 0) return { refused: "invalid", fields };
    return { instrumentId, date, kind, quantity, amount, fees } as Values;
  };

  /**
   * Whether a sale leaves the instrument's history with units sold that were
   * not held, on its own day or on a later one. A history that already has
   * some, as a connector's may, is no reason to refuse a sale that adds none.
   */
  const oversells = async (tx: HostApi["db"], values: Values, except = 0) => {
    if (values.kind !== "sell") return false;
    const others = await tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.instrumentId, values.instrumentId), ne(transactions.id, except)));
    // One changed keeps its place in the day; a new one comes last.
    const id = except || Number.MAX_SAFE_INTEGER;
    return shortfall([...others, { ...values, id }]) > shortfall(others);
  };
  const oversold = () => invalid("quantity", "investments:errors.oversold");

  /** The row a write names, if it is there, at that version and entered by hand. */
  const editable = async ({ id, version }: Versioned) => {
    const [row] = await db.select().from(transactions).where(eq(transactions.id, id)).limit(1);
    if (!row) return { refused: "missing" } as const;
    if (row.connector !== null) return { refused: "read_only" } as const;
    return row.version === version ? row : ({ refused: "stale" } as const);
  };
  const at = ({ id, version }: Versioned) =>
    and(eq(transactions.id, id), eq(transactions.version, version), isNull(transactions.connector));

  return {
    async list({ sort, direction, limit, after, from, to, instrumentId }: TransactionQuery) {
      const by = SORTS[sort];
      const [order, compare] = direction === "asc" ? [asc, sql.raw(">")] : [desc, sql.raw("<")];
      const where: (SQL | undefined)[] = [
        from === null ? undefined : gte(transactions.date, `${from}-01`),
        to === null ? undefined : lte(transactions.date, `${to}-31`),
        instrumentId === null ? undefined : eq(transactions.instrumentId, instrumentId),
        after === null ? undefined : sql`(${by}, ${transactions.id}) ${compare} (${after[0]}, ${after[1]})`,
      ];
      const found = await db
        .select({
          id: transactions.id,
          version: transactions.version,
          date: transactions.date,
          kind: transactions.kind,
          quantity: transactions.quantity,
          amount: transactions.amount,
          fees: transactions.fees,
          instrumentId: transactions.instrumentId,
          instrument: instruments.name,
          connector: transactions.connector,
          sortValue: by,
        })
        .from(transactions)
        .innerJoin(instruments, eq(instruments.id, transactions.instrumentId))
        .where(and(...where))
        .orderBy(order(by), order(transactions.id))
        .limit(limit + 1);
      const page = found.slice(0, limit);
      const last = found.length > limit ? page.at(-1) : undefined;
      return {
        // A `sourceUrl` makes the table's row read-only; one that is not a web
        // address shows no link (docs/ui/declarative-spec.md, table).
        rows: page.map(({ sortValue: _by, connector, ...row }) =>
          connector === null ? row : { ...row, sourceUrl: connector },
        ),
        nextCursor: last ? writeCursor(last.sortValue, last.id) : null,
      };
    },

    async add(body: FormBody): Promise<{ id: number } | Refusal> {
      const values = await readValues(body);
      if ("refused" in values) return values;
      return transaction(async (tx) => {
        if (await oversells(tx, values)) return oversold();
        const [row] = await tx.insert(transactions).values(values).returning({ id: transactions.id });
        return row as { id: number };
      });
    },

    async change(target: Versioned, body: FormBody): Promise<Versioned | Refusal> {
      const current = await editable(target);
      if ("refused" in current) return current;
      const values = await readValues(body);
      if ("refused" in values) return values;
      return transaction(async (tx) => {
        if (await oversells(tx, values, target.id)) return oversold();
        const [written] = await tx
          .update(transactions)
          .set({ ...values, version: target.version + 1 })
          .where(at(target))
          .returning({ id: transactions.id, version: transactions.version });
        return written ?? { refused: "stale" };
      });
    },

    async remove(target: Versioned): Promise<{ id: number } | Refusal> {
      const current = await editable(target);
      if ("refused" in current) return current;
      const [removed] = await db.delete(transactions).where(at(target)).returning({ id: transactions.id });
      return removed ?? { refused: "stale" };
    },
  };
}
