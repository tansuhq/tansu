import { type Money, MonthSchema, NonNegativeMoneySchema } from "@tansuhq/contracts";
import { type FormBody, type HostApi, invalid, isId, type Refusal } from "@tansuhq/sdk";
import { and, asc, desc, eq, gte, isNull, lte, ne } from "drizzle-orm";
import type { LiabilityStore } from "./liabilities.ts";
import { balances, liabilities } from "./schema.ts";

export type BalanceQuery = { from: string | null; to: string | null; liabilityId: number | null };

export const isMonth = (value: unknown): value is string => MonthSchema.safeParse(value).success;
const isAmount = (value: unknown): value is Money => NonNegativeMoneySchema.safeParse(value).success;

/** The query string of `GET /balances`, checked; a string says what is wrong with it. */
export function readBalanceQuery(query: Record<string, string | undefined>): BalanceQuery | string {
  // A filter left empty is one the user did not set.
  const given = (name: string) => query[name] || null;
  const [from, to, liability] = [given("from"), given("to"), given("liabilityId")];
  if (![from, to].every((month) => month === null || isMonth(month))) return "from and to are YYYY-MM months";
  const liabilityId = liability === null ? null : Number(liability);
  if (liabilityId !== null && !isId(liabilityId)) return "liabilityId is a debt's id";
  return { from, to, liabilityId };
}

type Versioned = { id: number; version: number };
type Values = Pick<typeof balances.$inferInsert, "month" | "liabilityId" | "balance" | "payment" | "interest">;

/** The most rows a list answers with, latest months first. */
const MAX_ROWS = 1000;

/** The balances on record. `changed` hears the months each write touched. */
export function balanceStore(
  { db, clock }: Pick<HostApi, "db" | "clock">,
  { find: findLiability }: LiabilityStore,
  changed: (months: string[]) => void,
) {
  /** The body of a write as a row's values, or every field that is wrong with it. */
  const readValues = async (body: FormBody, except = 0): Promise<Values | Refusal> => {
    const { month, liabilityId, balance, payment = null, interest = null } = body;
    const fields: Record<string, string> = {};
    if (!isMonth(month)) fields.month = "debts:errors.month";
    // A balance is something seen: what is planned comes from the terms.
    else if (month > clock.month()) fields.month = "debts:errors.monthAhead";
    if (!isAmount(balance)) fields.balance = "debts:errors.balance";
    if (payment !== null && !isAmount(payment)) fields.payment = "debts:errors.payment";
    if (interest !== null && !isAmount(interest)) fields.interest = "debts:errors.payment";
    else if (isAmount(payment) && isAmount(interest) && interest > payment)
      fields.interest = "debts:errors.interestOver";
    if (!isId(liabilityId) || !(await findLiability(liabilityId))) fields.liabilityId = "debts:errors.liability";
    if (Object.keys(fields).length > 0) return { refused: "invalid", fields };
    const values = { month, liabilityId, balance, payment, interest } as Values;
    const taken = await db
      .select({ id: balances.id })
      .from(balances)
      .where(
        and(
          eq(balances.liabilityId, values.liabilityId),
          eq(balances.month, values.month),
          isNull(balances.connector),
          ne(balances.id, except),
        ),
      )
      .limit(1);
    return taken.length > 0 ? invalid("month", "debts:errors.monthTaken") : values;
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
    async list({ from, to, liabilityId }: BalanceQuery) {
      const rows = await db
        .select({
          id: balances.id,
          version: balances.version,
          month: balances.month,
          balance: balances.balance,
          payment: balances.payment,
          interest: balances.interest,
          liabilityId: balances.liabilityId,
          liability: liabilities.name,
          connector: balances.connector,
        })
        .from(balances)
        .innerJoin(liabilities, eq(liabilities.id, balances.liabilityId))
        .where(
          and(
            from === null ? undefined : gte(balances.month, from),
            to === null ? undefined : lte(balances.month, to),
            liabilityId === null ? undefined : eq(balances.liabilityId, liabilityId),
          ),
        )
        .orderBy(desc(balances.month), asc(balances.id))
        .limit(MAX_ROWS);
      // A `sourceUrl` makes the table's row read-only; one that is not a web
      // address shows no link (docs/ui/declarative-spec.md, table).
      return rows.map(({ connector, ...row }) => (connector === null ? row : { ...row, sourceUrl: connector }));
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
