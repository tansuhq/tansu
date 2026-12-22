import type { ExpensesFixture } from "../src/conformance/index.ts";
import type { ContractImplementation, ExpenseTransactions, MonthlyExpenses } from "../src/index.ts";
import { monthsInRange } from "../src/index.ts";

// The simplest provider of both expense query contracts: arrays in memory.
// The tests check the suites against it, and against broken copies of it.

export type Reference = {
  transactions: ContractImplementation<ExpenseTransactions>;
  monthly: ContractImplementation<MonthlyExpenses>;
};

export function reference(fixture: ExpensesFixture): Reference {
  const categories = fixture.categories.map((category, i) => ({ id: `c${i + 1}`, order: i + 1, ...category }));
  const idOf = (name: string) => categories.find((category) => category.name === name)?.id as string;
  const rows = fixture.transactions
    .map(({ category, ...row }, i) => ({
      ...row,
      id: `t${String(i + 1).padStart(3, "0")}`,
      categoryId: idOf(category),
      source: null,
      externalId: null,
      version: 1,
    }))
    .sort((a, b) => (a.date + a.id < b.date + b.id ? -1 : 1));
  const month = (row: { date: string }) => row.date.slice(0, 7);
  const sum = (list: typeof rows) => list.reduce((total, row) => total + row.amount, 0);

  return {
    transactions: {
      categories: () => categories,
      list({ from, to, categoryId, merchant, limit, cursor }) {
        const matching = rows.filter(
          (row) =>
            month(row) >= from &&
            month(row) <= to &&
            (categoryId === undefined || row.categoryId === categoryId) &&
            (merchant === undefined || row.merchant === merchant),
        );
        const start = cursor ? matching.findIndex((row) => row.id === cursor) + 1 : 0;
        const page = matching.slice(start, start + limit);
        const more = start + limit < matching.length;
        return { rows: page, nextCursor: more ? (page.at(-1)?.id ?? null) : null };
      },
    },
    monthly: {
      series: (range) =>
        [...monthsInRange(range)].map((key) => {
          const own = rows.filter((row) => month(row) === key);
          const current = fixture.today.slice(0, 7);
          const status =
            key === current ? "partial" : own.length === 0 ? "none" : key > current ? "partial" : "complete";
          const byCategory = categories
            .map(({ id }) => ({ categoryId: id, own: own.filter((row) => row.categoryId === id) }))
            .filter((entry) => entry.own.length > 0)
            .map((entry) => ({ categoryId: entry.categoryId, amount: sum(entry.own) }));
          const fixed = sum(own.filter((row) => categories.find(({ id }) => id === row.categoryId)?.fixed));
          return { month: key, status, total: sum(own), fixed, byCategory };
        }),
    },
  };
}
