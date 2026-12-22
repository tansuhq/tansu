import type { ExpenseTransactions, MonthlyExpenses, SingleClient } from "@tansuhq/contracts";
import {
  type ExpensesFixture,
  expenseTransactionsConformance,
  monthlyExpensesConformance,
} from "@tansuhq/contracts/conformance";
import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/index.ts";
import { nameKey } from "../src/names.ts";

const dir = new URL("..", import.meta.url).pathname;
const BOTH = ["expense-transactions@1", "monthly-expenses@1"];

let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
});
afterEach(() => harness.close());

/** Stores a suite's fixture as if the user had typed it. */
const seed = async ({ today, categories, transactions }: ExpensesFixture) => {
  harness.clock.set(`${today}T12:00:00Z`);
  for (const { name, fixed } of categories)
    harness.sql.all(
      "INSERT INTO expenses_categories (name, name_key, fixed) VALUES (?, ?, ?)",
      name,
      nameKey(name),
      fixed ? 1 : 0,
    );
  for (const { date, precision, amount, category, merchant, description } of transactions)
    harness.sql.all(
      `INSERT INTO expenses_transactions (date, precision, amount, category_id, merchant, description)
       SELECT ?, ?, ?, id, ?, ? FROM expenses_categories WHERE name = ?`,
      date,
      precision,
      amount,
      merchant,
      description,
      category,
    );
};
const list = () => harness.provided("expense-transactions@1") as SingleClient<ExpenseTransactions>;
const monthly = () => harness.provided("monthly-expenses@1") as SingleClient<MonthlyExpenses>;

// Rule 20: a provider passes its contracts' conformance suites.
describe("expense-transactions@1 conformance", () => {
  for (const testCase of expenseTransactionsConformance.cases)
    it(testCase.name, async () => {
      await seed(testCase.fixture);
      await testCase.run(list());
    });
});
describe("monthly-expenses@1 conformance", () => {
  for (const testCase of monthlyExpensesConformance.cases)
    it(testCase.name, async () => {
      await seed(testCase.fixture);
      await testCase.run(monthly());
    });
});

describe("the contracts beyond their suites", () => {
  it("lists the starter categories on an instance nobody has opened yet", async () => {
    const categories = await list().categories();
    expect(categories).toHaveLength(12);
    expect(categories[0]).toEqual({ id: "1", name: "Housing", fixed: true, order: 1 });
  });

  it("answers an unknown category with nothing and an invented cursor with a failure", async () => {
    const range = { from: "2030-01", to: "2030-12" };
    for (const categoryId of ["abc", "0", "9999"])
      expect(await list().list({ ...range, categoryId })).toEqual({ rows: [], nextCursor: null });
    await expect(list().list({ ...range, cursor: "nope" })).rejects.toMatchObject({ code: "provider_failed" });
  });

  it("turns the month over at the household's midnight, not at UTC's", async () => {
    const auckland = await createHarness({
      dir,
      plugin,
      instance: { timeZone: "Pacific/Auckland" },
      now: "2030-06-30T11:59:00Z",
    });
    const status = async () =>
      (
        await (auckland.provided("monthly-expenses@1") as SingleClient<MonthlyExpenses>).series({
          from: "2030-06",
          to: "2030-07",
        })
      ).map((entry) => entry.status);
    expect(await status()).toEqual(["partial", "none"]);
    auckland.clock.set("2030-06-30T12:00:00Z");
    expect(await status()).toEqual(["none", "partial"]);
    auckland.close();
  });

  it("answers 600 months on an empty store", async () => {
    const months = await monthly().series({ from: "1981-01", to: "2030-12" });
    expect(months).toHaveLength(600);
    expect(months.every(({ total }) => total === 0)).toBe(true);
  });
});

describe("announcing changes", () => {
  const send = async (path: string, method: string, body: unknown) => {
    harness.emitted.length = 0;
    const response = await harness.request(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await response.json()) as { id: number };
  };
  const announced = (months?: string[]) => BOTH.map((contractId) => (months ? { contractId, months } : { contractId }));
  const expense = { date: "2030-01-15", amount: 1250, categoryId: 3 };

  it("names the months an expense left and reached", async () => {
    const { id } = await send("/transactions", "POST", expense);
    expect(harness.emitted).toEqual(announced(["2030-01"]));
    await send("/transactions", "PATCH", { ...expense, id, version: 1, amount: 5 });
    expect(harness.emitted).toEqual(announced(["2030-01"]));
    await send("/transactions", "PATCH", { ...expense, id, version: 2, date: "2029-12-31" });
    expect(harness.emitted).toEqual(announced(["2029-12", "2030-01"]));
    await send("/transactions", "DELETE", { id, version: 3 });
    expect(harness.emitted).toEqual(announced(["2029-12"]));
  });

  it("names no month when a category changes", async () => {
    const { id } = await send("/categories", "POST", { name: "Garden" });
    expect(harness.emitted).toEqual(announced());
    await send("/categories", "PATCH", { id, version: 1, name: "Garden", fixed: true });
    expect(harness.emitted).toEqual(announced());
    await send("/categories", "DELETE", { id, version: 2 });
    expect(harness.emitted).toEqual(announced());
  });

  it("stays silent when nothing was written", async () => {
    await send("/transactions", "POST", { ...expense, amount: "x" });
    await send("/transactions", "PATCH", { ...expense, id: 9, version: 1 });
    await send("/categories", "DELETE", { id: 1, version: 9 });
    expect(harness.emitted).toEqual([]);
  });
});
