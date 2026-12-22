import type { SingleClient } from "../define.ts";
import type { ExpenseTransaction, ExpenseTransactions, MonthlyExpenses } from "../expenses.ts";
import type { Money } from "../money.ts";
import { addMonths, type IsoDate, type MonthRange, monthsInRange, type Precision } from "../time.ts";
import { rangeCases, repeatCase, same } from "./query.ts";
import { type ConformanceSuite, expectThat } from "./suite.ts";

/**
 * What an expense provider seeds before a case: the instance's date and the
 * rows to store. Categories are named, because a provider assigns its own
 * ids. A provider may hold other categories too, never other transactions.
 */
export type ExpensesFixture = {
  today: IsoDate;
  categories: readonly { name: string; fixed: boolean }[];
  transactions: readonly {
    date: IsoDate;
    precision: Precision;
    amount: Money;
    category: string;
    merchant: string | null;
    description: string | null;
  }[];
};

type Row = ExpensesFixture["transactions"][number];
const row = (date: IsoDate, amount: Money, category: string, merchant: string | null = null, more: Partial<Row> = {}) =>
  ({ date, precision: "day", amount, category, merchant, description: null, ...more }) satisfies Row;

// Synthetic, as every fixture is (rule 9). April is a gap, July is in
// progress, August is dated ahead.
const FIXTURE: ExpensesFixture = {
  today: "2030-07-15",
  categories: [
    { name: "Lodging", fixed: true },
    { name: "Food", fixed: false },
    { name: "Città & più", fixed: false },
    { name: "Insurance", fixed: true },
  ],
  transactions: [
    row("2030-02-28", 1_250, "Food", "Corner shop"),
    row("2030-03-01", 80_000, "Lodging", "Landlord", { description: "March" }),
    row("2030-03-01", 9_900, "Insurance", null, { precision: "month" }),
    row("2030-03-01", 700, "Food", "Corner shop"),
    row("2030-03-14", 2_345, "Food", "Corner shop", { description: "Dinner, 4 people" }),
    row("2030-03-14", 1_800, "Città & più", "Caffè Nº 1"),
    row("2030-03-31", -345, "Food", "Corner shop", { description: "Returned bottle" }),
    // Bought and returned: data whose total is zero.
    row("2030-05-02", 4_000, "Città & più", "Caffè Nº 1"),
    row("2030-05-09", -4_000, "Città & più", "Caffè Nº 1"),
    row("2030-06-10", 500, "Food"),
    row("2030-06-11", -2_500, "Food", "Corner shop"),
    row("2030-07-03", 600, "Food", "Corner shop"),
    row("2030-08-01", 80_000, "Lodging", "Landlord"),
  ],
};
const EMPTY: ExpensesFixture = { today: FIXTURE.today, categories: [], transactions: [] };
const ALL: MonthRange = { from: "2030-01", to: "2030-12" };

const inRange = ({ date }: { date: IsoDate }, { from, to }: MonthRange) =>
  date.slice(0, 7) >= from && date.slice(0, 7) <= to;
const sum = (rows: readonly { amount: Money }[]) => rows.reduce((total, { amount }) => total + amount, 0);

type Transactions = SingleClient<ExpenseTransactions>;
type ListQuery = Parameters<Transactions["list"]>[0];

/** The rows as the fixture writes them, in an order that does not depend on the provider's ids. */
async function asFixture(client: Transactions, rows: readonly ExpenseTransaction[]): Promise<string[]> {
  const names = new Map((await client.categories()).map(({ id, name }) => [id, name]));
  return rows
    .map((r) => fingerprint({ ...r, category: names.get(r.categoryId) ?? `unknown id ${r.categoryId}` }))
    .sort();
}
const fingerprint = ({ date, precision, amount, category, merchant, description }: Row) =>
  JSON.stringify([date, precision, amount, category, merchant, description]);
const expected = (keep: (r: Row) => boolean) => FIXTURE.transactions.filter(keep).map(fingerprint).sort();

async function categoryId(client: Transactions, name: string): Promise<string> {
  const found = (await client.categories()).find((category) => category.name === name);
  expectThat(found !== undefined, `categories() lists ${name}`);
  return found.id;
}

async function everyPage(client: Transactions, query: ListQuery): Promise<ExpenseTransaction[]> {
  const rows: ExpenseTransaction[] = [];
  let cursor: string | null = null;
  // One page per row, and one more that may be empty, is the most a provider needs.
  for (let page = 0; page <= FIXTURE.transactions.length; page++) {
    const answer: Awaited<ReturnType<Transactions["list"]>> = await client.list({ ...query, cursor });
    expectThat(answer.rows.length <= (query.limit ?? 500), "a page holds at most `limit` rows");
    rows.push(...answer.rows);
    cursor = answer.nextCursor;
    if (cursor === null) return rows;
  }
  throw new Error("paging does not end");
}

export const expenseTransactionsConformance: ConformanceSuite<ExpensesFixture, Transactions> = {
  contractId: "expense-transactions@1",
  cases: [
    ...rangeCases<ExpensesFixture, Transactions>(FIXTURE, (client, range) => client.list(range)),
    ...[0, 1001, 1.5].map((limit) => ({
      name: `rejects a limit of ${limit}`,
      fixture: FIXTURE,
      async run(client: Transactions) {
        const code = await client.list({ ...ALL, limit }).then(
          () => "no error",
          (error: { code?: string }) => error.code,
        );
        expectThat(code === "invalid_input", `a limit of ${limit} is invalid input`);
      },
    })),
    repeatCase(FIXTURE, (client) => client.list(ALL)),
    {
      name: "answers an empty store with no rows",
      fixture: EMPTY,
      async run(client) {
        expectThat(same(await client.list(ALL), { rows: [], nextCursor: null }), "no rows and no next page");
      },
    },
    {
      name: "lists every row as stored, refunds and month-precision rows included",
      fixture: FIXTURE,
      async run(client) {
        const { rows } = await client.list(ALL);
        expectThat(
          same(
            await asFixture(client, rows),
            expected(() => true),
          ),
          "the rows are the stored ones",
        );
        expectThat(new Set(rows.map(({ id }) => id)).size === rows.length, "ids are unique");
      },
    },
    {
      name: "keeps to the months asked for, both ends included",
      fixture: FIXTURE,
      async run(client) {
        for (const range of [
          { from: "2030-03", to: "2030-03" },
          { from: "2030-02", to: "2030-05" },
        ]) {
          const { rows } = await client.list(range);
          const want = expected((r) => inRange(r, range));
          expectThat(same(await asFixture(client, rows), want), `rows of ${range.from} to ${range.to}`);
        }
      },
    },
    {
      name: "sorts by date",
      fixture: FIXTURE,
      async run(client) {
        const dates = (await client.list(ALL)).rows.map(({ date }) => date);
        expectThat(same(dates, [...dates].sort()), "dates ascend");
      },
    },
    {
      name: "visits every row once with any page size",
      fixture: FIXTURE,
      async run(client) {
        const whole = (await client.list(ALL)).rows.map(({ id }) => id);
        for (const limit of [1, 2, 3, 5, whole.length, whole.length + 1]) {
          const paged = (await everyPage(client, { ...ALL, limit })).map(({ id }) => id);
          expectThat(same(paged, whole), `pages of ${limit} give the whole list, in order`);
        }
      },
    },
    {
      name: "filters by category and by merchant, refunds included",
      fixture: FIXTURE,
      async run(client) {
        const food = await categoryId(client, "Food");
        for (const [query, keep] of [
          [{ categoryId: food }, (r: Row) => r.category === "Food"],
          [{ merchant: "Corner shop" }, (r: Row) => r.merchant === "Corner shop"],
          [{ merchant: "Caffè Nº 1" }, (r: Row) => r.merchant === "Caffè Nº 1"],
          [{ categoryId: food, merchant: "Landlord" }, () => false],
        ] as const) {
          const rows = await everyPage(client, { ...ALL, ...query, limit: 2 });
          expectThat(same(await asFixture(client, rows), expected(keep)), "exactly the matching rows, paged or not");
        }
      },
    },
    {
      name: "lists the categories with their flag and a creation order",
      fixture: FIXTURE,
      async run(client) {
        const categories = await client.categories();
        const seeded = FIXTURE.categories.map(({ name }) => categories.find((category) => category.name === name));
        expectThat(
          seeded.every((category, i) => category?.fixed === FIXTURE.categories[i]?.fixed),
          "every category is listed with its fixed flag",
        );
        const orders = seeded.map((category) => category?.order ?? 0);
        expectThat(
          same(
            orders,
            [...orders].sort((a, b) => a - b),
          ),
          "order follows creation",
        );
        expectThat(new Set(categories.map(({ order }) => order)).size === categories.length, "orders are unique");
        const ids = new Set(categories.map(({ id }) => id));
        const { rows } = await client.list(ALL);
        expectThat(
          rows.every((r) => ids.has(r.categoryId)),
          "every row's category is listed",
        );
      },
    },
  ],
};

type Monthly = SingleClient<MonthlyExpenses>;

const series = async (client: Monthly) =>
  new Map((await client.series(ALL)).map((entry) => [entry.month, entry] as const));

export const monthlyExpensesConformance: ConformanceSuite<ExpensesFixture, Monthly> = {
  contractId: "monthly-expenses@1",
  cases: [
    ...rangeCases<ExpensesFixture, Monthly>(FIXTURE, (client, range) => client.series(range)),
    repeatCase(FIXTURE, (client) => client.series(ALL)),
    {
      name: "answers an empty store with empty months",
      fixture: EMPTY,
      async run(client) {
        const months = await client.series(ALL);
        expectThat(months.length === 12, "one entry per month");
        expectThat(
          months.every((m) => m.total === 0 && m.fixed === 0 && m.byCategory.length === 0),
          "every total is zero",
        );
        expectThat(
          months.every((m) => m.status === (m.month === EMPTY.today.slice(0, 7) ? "partial" : "none")),
          "every month is `none`, except the current one",
        );
      },
    },
    {
      name: "has one entry per month, in order, over the longest range",
      fixture: FIXTURE,
      async run(client) {
        for (const range of [
          ALL,
          { from: "2030-04", to: "2030-04" },
          { from: addMonths("2030-12", -599), to: "2030-12" },
        ]) {
          const months = (await client.series(range)).map(({ month }) => month);
          expectThat(same(months, [...monthsInRange(range)]), `every month from ${range.from} to ${range.to}, once`);
        }
      },
    },
    {
      name: "tells complete, partial and missing months apart",
      fixture: FIXTURE,
      async run(client) {
        const months = await series(client);
        const status = (month: string) => months.get(month)?.status;
        expectThat(status("2030-01") === "none", "a month before the first record is `none`");
        expectThat(status("2030-04") === "none", "a gap is `none`");
        expectThat(status("2030-03") === "complete", "a past month with rows is `complete`");
        expectThat(status("2030-05") === "complete", "a past month whose rows cancel out is `complete`");
        expectThat(status("2030-07") === "partial", "the current month is `partial`");
        expectThat(status("2030-08") === "partial", "a later month with rows is `partial`");
        expectThat(status("2030-12") === "none", "a later month without rows is `none`");
      },
    },
    {
      name: "totals each month to the minor unit, net of refunds",
      fixture: FIXTURE,
      async run(client) {
        const fixed = new Set(FIXTURE.categories.filter((c) => c.fixed).map((c) => c.name));
        for (const [month, entry] of await series(client)) {
          const rows = FIXTURE.transactions.filter((r) => r.date.startsWith(month));
          expectThat(entry.total === sum(rows), `${month}: total is the sum of the rows`);
          expectThat(entry.fixed === sum(rows.filter((r) => fixed.has(r.category))), `${month}: fixed categories only`);
        }
      },
    },
    {
      name: "splits each month by category",
      fixture: FIXTURE,
      async run(client) {
        for (const [month, entry] of await series(client)) {
          const rows = FIXTURE.transactions.filter((r) => r.date.startsWith(month));
          const want = FIXTURE.categories.map(({ name }) => sum(rows.filter((r) => r.category === name)));
          // A category whose rows cancel out may be listed with zero or left out.
          const amounts = (list: readonly Money[]) => list.filter((amount) => amount !== 0).sort((a, b) => a - b);
          const got = entry.byCategory.map(({ amount }) => amount);
          expectThat(same(amounts(got), amounts(want)), `${month}: each category's own sum`);
          expectThat(sum(entry.byCategory) === entry.total, `${month}: the split adds up to the total`);
          const ids = entry.byCategory.map((c) => c.categoryId);
          expectThat(new Set(ids).size === ids.length, `${month}: a category appears once`);
        }
      },
    },
  ],
};
