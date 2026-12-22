import {
  type ContractImplementation,
  type ExpenseTransactions,
  type MonthlyExpenses,
  type MonthlyExpensesRow,
  type MonthRange,
  type MonthStatus,
  monthsInRange,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { asc, eq, sql } from "drizzle-orm";
import type { CategoryStore } from "./categories.ts";
import { isId } from "./http.ts";
import { categories, transactions } from "./schema.ts";
import { readCursor, type TransactionStore } from "./transactions.ts";

/** Announces a write to the consumers of both contracts; without `months`, every month may have changed. */
export const announceChanges = (api: Pick<HostApi, "emit">) => (months?: string[]) => {
  for (const contractId of ["expense-transactions@1", "monthly-expenses@1"])
    api.emit("contract.changed", months ? { contractId, months } : { contractId });
};

/** `month` as of `now`, the instance's current month (docs/contracts/v1.md, monthly-expenses@1). */
const statusOf = (month: string, now: string, hasRows: boolean): MonthStatus => {
  if (month === now) return "partial";
  if (!hasRows) return "none";
  return month > now ? "partial" : "complete";
};

/** One entry per month of the range: totals in SQL, and the months without rows filled in. */
export async function monthlySeries(
  api: Pick<HostApi, "db" | "clock">,
  { from, to }: MonthRange,
): Promise<MonthlyExpensesRow[]> {
  const month = sql<string>`substr(${transactions.date}, 1, 7)`;
  const sums = await api.db
    .select({
      month,
      categoryId: transactions.categoryId,
      fixed: categories.fixed,
      amount: sql<number>`sum(${transactions.amount})`.mapWith(Number),
    })
    .from(transactions)
    .innerJoin(categories, eq(categories.id, transactions.categoryId))
    .where(sql`${transactions.date} BETWEEN ${`${from}-01`} AND ${`${to}-31`}`)
    .groupBy(month, transactions.categoryId)
    .orderBy(asc(transactions.categoryId));

  const now = api.clock.month();
  const series = new Map<string, MonthlyExpensesRow>();
  for (const each of monthsInRange({ from, to }))
    series.set(each, { month: each, status: statusOf(each, now, false), total: 0, fixed: 0, byCategory: [] });
  for (const { month: each, categoryId, fixed, amount } of sums) {
    const entry = series.get(each) as MonthlyExpensesRow;
    entry.status = statusOf(each, now, true);
    entry.total += amount;
    if (fixed) entry.fixed += amount;
    entry.byCategory.push({ categoryId: String(categoryId), amount });
  }
  return [...series.values()];
}

/** Provides `expense-transactions@1` and `monthly-expenses@1`, whose ids are the tables' as strings. */
export function provideExpenses(
  api: Pick<HostApi, "db" | "clock" | "provide">,
  categoryStore: CategoryStore,
  transactionStore: TransactionStore,
): void {
  const individual: ContractImplementation<ExpenseTransactions> = {
    async list({ from, to, limit, cursor, categoryId, merchant }) {
      const after = cursor ? readCursor(cursor, "date") : null;
      if (cursor && !after) throw new Error("the cursor is not one this list gave");
      const category = categoryId === undefined ? null : Number(categoryId);
      // An id this plugin never gave matches nothing.
      if (category !== null && !isId(category)) return { rows: [], nextCursor: null };
      const page = await transactionStore.list({
        sort: "date",
        direction: "asc",
        limit,
        after,
        from,
        to,
        categoryId: category,
        merchant: merchant ?? null,
      });
      return {
        rows: page.rows.map(({ id, categoryId: owner, category: _name, ...row }) => ({
          ...row,
          id: String(id),
          categoryId: String(owner),
        })),
        nextCursor: page.nextCursor,
      };
    },
    async categories() {
      return (await categoryStore.list()).map(({ id, name, fixed }) => ({ id: String(id), name, fixed, order: id }));
    },
  };
  api.provide("expense-transactions@1", individual);

  const monthly: ContractImplementation<MonthlyExpenses> = { series: (range) => monthlySeries(api, range) };
  api.provide("monthly-expenses@1", monthly);
}
