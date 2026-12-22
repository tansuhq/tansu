import { describe, expect, it } from "vitest";
import {
  type ExpensesFixture,
  expenseTransactionsConformance,
  monthlyExpensesConformance,
  runConformance,
} from "../src/conformance/index.ts";
import {
  CONTRACTS,
  ExpenseTransactionSchema,
  expenseTransactions,
  monthlyExpenses,
  type SingleClient,
  validatingClient,
} from "../src/index.ts";
import { type Reference, reference } from "./expenses-reference.ts";

type Transactions = Reference["transactions"];
type Monthly = Reference["monthly"];
type List = Awaited<ReturnType<Transactions["list"]>>;
type Series = Awaited<ReturnType<Monthly["series"]>>;
type Break<T> = (good: T) => T;

const failures = async (results: Promise<{ name: string; ok: boolean }[]>) =>
  (await results).filter((result) => !result.ok).map((result) => result.name);

const transactions = (alter: Break<Transactions> = (good) => good) =>
  failures(
    runConformance(
      expenseTransactionsConformance,
      (fixture: ExpensesFixture) =>
        validatingClient(
          expenseTransactions,
          alter(reference(fixture).transactions),
          "reference",
        ) as unknown as SingleClient<typeof expenseTransactions>,
    ),
  );
const monthly = (alter: Break<Monthly> = (good) => good) =>
  failures(
    runConformance(
      monthlyExpensesConformance,
      (fixture: ExpensesFixture) =>
        validatingClient(monthlyExpenses, alter(reference(fixture).monthly), "reference") as unknown as SingleClient<
          typeof monthlyExpenses
        >,
    ),
  );

const list =
  (change: (answer: List, query: Parameters<Transactions["list"]>[0]) => List): Break<Transactions> =>
  (good) => ({ ...good, list: async (query) => change(await good.list(query), query) });
const months =
  (change: (answer: Series) => Series): Break<Monthly> =>
  (good) => ({ series: async (query) => change(await good.series(query)) });

describe("expense-transactions@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("expense-transactions@1")).toBe(expenseTransactions);
    expect(await transactions()).toEqual([]);
  });

  it.each<[string, Break<Transactions>, RegExp]>([
    ["drops refunds", list((a) => ({ ...a, rows: a.rows.filter((r) => r.amount > 0) })), /as stored/],
    [
      "loses the precision",
      list((a) => ({ ...a, rows: a.rows.map((r) => ({ ...r, precision: "day" })) })),
      /as stored/,
    ],
    ["ignores the range", (good) => ({ ...good, list: (q) => good.list({ ...q, from: "2030-01" }) }), /both ends/],
    ["sorts newest first", list((a) => ({ ...a, rows: [...a.rows].reverse() })), /sorts by date/],
    ["never gives a next page", list((a) => ({ ...a, nextCursor: null })), /any page size/],
    [
      "starts every page at the top",
      (good) => ({ ...good, list: (q) => good.list({ ...q, cursor: null }) }),
      /any page/,
    ],
    [
      "ignores the category",
      (good) => ({ ...good, list: (q) => good.list({ ...q, categoryId: undefined }) }),
      /filters/,
    ],
    ["ignores the merchant", (good) => ({ ...good, list: (q) => good.list({ ...q, merchant: undefined }) }), /filters/],
    [
      "forgets the fixed flag",
      (good) => ({
        ...good,
        categories: async () => (await good.categories()).map((c) => ({ ...c, fixed: false })),
      }),
      /categories with their flag/,
    ],
    [
      "gives every category one order",
      (good) => ({ ...good, categories: async () => (await good.categories()).map((c) => ({ ...c, order: 1 })) }),
      /categories with their flag/,
    ],
    [
      "invents ids on each call",
      list((a) => ({ ...a, rows: a.rows.map((r) => ({ ...r, id: `${r.id}-${Math.random()}` })) })),
      /same input/,
    ],
    [
      "fails on an empty store",
      list((a) => {
        if (a.rows.length === 0) throw new Error("no rows");
        return a;
      }),
      /empty store/,
    ],
  ])("fails a provider that %s", async (_, alter, name) => {
    expect((await transactions(alter)).join("\n")).toMatch(name);
  });

  it("fails a client that does not validate its input", async () => {
    const names = await failures(
      runConformance(
        expenseTransactionsConformance,
        (fixture: ExpensesFixture) =>
          ({
            ...reference({ ...fixture, transactions: [] }).transactions,
            list: async () => ({ rows: [], nextCursor: null }),
          }) as unknown as SingleClient<typeof expenseTransactions>,
      ),
    );
    expect(names.filter((name) => name.startsWith("rejects"))).toHaveLength(7);
  });
});

describe("monthly-expenses@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("monthly-expenses@1")).toBe(monthlyExpenses);
    expect(await monthly()).toEqual([]);
  });

  const each = (change: (m: Series[number]) => Series[number]) => months((a) => a.map(change));
  it.each<[string, Break<Monthly>, RegExp]>([
    ["leaves gaps out", months((a) => a.filter((m) => m.status !== "none")), /one entry per month/],
    ["sorts newest first", months((a) => [...a].reverse()), /one entry per month/],
    [
      "calls the current month complete",
      each((m) => ({ ...m, status: m.status === "partial" ? "complete" : m.status })),
      /apart/,
    ],
    ["calls a month that nets to zero empty", each((m) => ({ ...m, status: m.total ? m.status : "none" })), /apart/],
    ["counts everything as fixed", each((m) => ({ ...m, fixed: m.total })), /minor unit/],
    ["rounds the total", each((m) => ({ ...m, total: Math.round(m.total / 100) * 100 })), /minor unit/],
    [
      "splits into one category",
      each((m) => ({ ...m, byCategory: m.total ? [{ categoryId: "c1", amount: m.total }] : [] })),
      /by category/,
    ],
    [
      "lists a category twice",
      each((m) => ({
        ...m,
        byCategory: m.byCategory.flatMap((c) => [c, { ...c, amount: 0 }]),
      })),
      /by category/,
    ],
    ["makes up a total for an empty store", each((m) => (m.total ? m : { ...m, total: 1 })), /empty store/],
    ["is not deterministic", each((m) => ({ ...m, total: m.total + Math.floor(Math.random() * 1e6) })), /same input/],
  ])("fails a provider that %s", async (_, alter, name) => {
    expect((await monthly(alter)).join("\n")).toMatch(name);
  });
});

describe("the expense schemas", () => {
  const { input } = expenseTransactions.methods.list;
  const range = { from: "2030-01", to: "2030-02" };

  it("defaults the page size and takes a null cursor as the first page", () => {
    expect(input.parse(range)).toEqual({ ...range, limit: 500 });
    expect(input.parse({ ...range, cursor: null, limit: 1000 })).toMatchObject({ cursor: null, limit: 1000 });
  });

  it("refuses a month-precision date inside the month and an unsafe amount", () => {
    const row = {
      id: "1",
      date: "2030-01-01",
      precision: "month",
      amount: 100,
      categoryId: "1",
      merchant: null,
      description: null,
      source: null,
      externalId: null,
      version: 1,
    };
    expect(ExpenseTransactionSchema.safeParse(row).success).toBe(true);
    expect(ExpenseTransactionSchema.safeParse({ ...row, date: "2030-01-02" }).success).toBe(false);
    expect(ExpenseTransactionSchema.safeParse({ ...row, amount: 10.5 }).success).toBe(false);
  });
});
