import { MonthSchema } from "@tansuhq/contracts";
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
import type { AccountStore } from "./accounts.ts";
import { accounts, balances } from "./schema.ts";

// What each sortable column orders by; rows with equal values go by id,
// which makes the order total.
const SORTS = {
  month: sql<string>`${balances.month}`,
  balance: sql<number>`${balances.balance}`.mapWith(Number),
  account: sql<string>`${accounts.nameKey}`,
};
type Sort = keyof typeof SORTS;
const SORT_KINDS: Record<Sort, SortKind> = { month: "text", balance: "integer", account: "text" };

export type BalanceQuery = PageQuery<Sort> & {
  from: string | null;
  to: string | null;
  accountId: number | null;
};

export const isMonth = (value: unknown): value is string => MonthSchema.safeParse(value).success;
const isBalance = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** The query string of `GET /balances`, checked; a string says what is wrong with it. */
export function readBalanceQuery(query: Record<string, string | undefined>): BalanceQuery | string {
  // A filter left empty is one the user did not set.
  const given = (name: string) => query[name] || null;
  const [from, to] = [given("from"), given("to")];
  if (![from, to].every((month) => month === null || isMonth(month))) return "from and to are YYYY-MM months";
  const account = given("accountId");
  const accountId = account === null ? null : Number(account);
  if (accountId !== null && !isId(accountId)) return "accountId is an account's id";
  const page = readPageQuery(query, SORT_KINDS, "month");
  if (typeof page === "string") return page;
  return { from, to, accountId, ...page };
}

type Versioned = { id: number; version: number };
type Values = { month: string; accountId: number; balance: number; costBasis: number | null };

/** `changed` hears the months each write touched. */
export function balanceStore(
  { db, clock }: Pick<HostApi, "db" | "clock">,
  { find: findAccount }: AccountStore,
  changed: (months: string[]) => void,
) {
  /** The body of a write as a row's values, or every field that is wrong with it. */
  const readValues = async (body: FormBody, except = 0): Promise<Values | Refusal> => {
    const { month, accountId, balance, costBasis = null } = body;
    const fields: Record<string, string> = {};
    if (!isMonth(month)) fields.month = "net-worth:errors.month";
    // A balance is something seen, not planned: the series would hide it.
    else if (month > clock.month()) fields.month = "net-worth:errors.monthAhead";
    if (!isBalance(balance)) fields.balance = "net-worth:errors.balance";
    if (costBasis !== null && !isBalance(costBasis)) fields.costBasis = "net-worth:errors.costBasis";
    if (!isId(accountId) || !(await findAccount(accountId))) fields.accountId = "net-worth:errors.account";
    if (Object.keys(fields).length > 0) return { refused: "invalid", fields };
    const values = { month, accountId, balance, costBasis } as Values;
    const taken = await db
      .select({ id: balances.id })
      .from(balances)
      .where(
        and(
          eq(balances.accountId, values.accountId),
          eq(balances.month, values.month),
          isNull(balances.connector),
          ne(balances.id, except),
        ),
      )
      .limit(1);
    return taken.length > 0 ? invalid("month", "net-worth:errors.monthTaken") : values;
  };

  /** The row a write names, if it is there, at that version and entered by hand. */
  const editable = async ({ id, version }: Versioned) => {
    const [row] = await db.select().from(balances).where(eq(balances.id, id)).limit(1);
    if (!row) return { refused: "missing" } as const;
    if (row.connector !== null) return { refused: "read_only" } as const;
    return row.version === version ? row : ({ refused: "stale" } as const);
  };
  const at = ({ id, version }: Versioned) =>
    and(eq(balances.id, id), eq(balances.version, version), isNull(balances.connector));

  return {
    async list({ from, to, accountId, sort, direction, limit, after }: BalanceQuery) {
      const by = SORTS[sort];
      const [order, compare] = direction === "asc" ? [asc, sql.raw(">")] : [desc, sql.raw("<")];
      const where: (SQL | undefined)[] = [
        from === null ? undefined : gte(balances.month, from),
        to === null ? undefined : lte(balances.month, to),
        accountId === null ? undefined : eq(balances.accountId, accountId),
        after === null ? undefined : sql`(${by}, ${balances.id}) ${compare} (${after[0]}, ${after[1]})`,
      ];
      const found = await db
        .select({
          id: balances.id,
          version: balances.version,
          month: balances.month,
          balance: balances.balance,
          costBasis: balances.costBasis,
          accountId: balances.accountId,
          account: accounts.name,
          connector: balances.connector,
          sortValue: by,
        })
        .from(balances)
        .innerJoin(accounts, eq(accounts.id, balances.accountId))
        .where(and(...where))
        .orderBy(order(by), order(balances.id))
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
      const [row] = await db.insert(balances).values(values).returning({ id: balances.id });
      changed([values.month]);
      return row as { id: number };
    },

    async change(target: Versioned, body: FormBody): Promise<Versioned | Refusal> {
      const current = await editable(target);
      if ("refused" in current) return current;
      const values = await readValues(body, target.id);
      if ("refused" in values) return values;
      const written = await db
        .update(balances)
        .set({ ...values, version: target.version + 1 })
        .where(at(target))
        .returning({ id: balances.id, version: balances.version });
      if (!written[0]) return { refused: "stale" };
      changed([...new Set([current.month, values.month])].sort());
      return written[0];
    },

    async remove(target: Versioned): Promise<{ id: number } | Refusal> {
      const current = await editable(target);
      if ("refused" in current) return current;
      const removed = await db.delete(balances).where(at(target)).returning({ id: balances.id });
      if (!removed[0]) return { refused: "stale" };
      changed([current.month]);
      return removed[0];
    },
  };
}
export type BalanceStore = ReturnType<typeof balanceStore>;
