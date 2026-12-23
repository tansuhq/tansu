import { describe, expect, it } from "vitest";
import { type Household, readHousehold } from "../src/household.ts";
import { account, household, type Invented, loan, monthsTo, NOW, start } from "./helpers.ts";

const read = async (invented: Invented, loansInExpenses = true): Promise<Household> => {
  const harness = await start({}, household(invented));
  const result = await readHousehold(harness.api, loansInExpenses);
  harness.close();
  return result;
};
const last = monthsTo("2029-12", 3);

describe("the household", () => {
  it("counts complete months only, with gaps left out", async () => {
    const { outgoings } = await read({
      expenses: [
        { month: "2029-08", total: 700, fixed: 300 },
        { month: "2029-10", total: 900 },
        { month: NOW, total: 50 },
      ],
    });
    expect(outgoings.map(({ month, total, fixed }) => [month, total, fixed])).toEqual([
      ["2029-08", 700, 300],
      ["2029-10", 900, 900],
    ]);
  });

  it("knows what a month left, and which income does not end with work", async () => {
    const { balance } = await read({
      expenses: last.map((month) => ({ month, total: 1000 })),
      income: last.map((month) => ({ month, bySource: { salary: 2000, flat: 500, dividends: 40 } })),
      sources: { salary: "work", flat: "property", dividends: "investment" },
    });
    expect(balance.at(-1)).toEqual({ month: "2029-12", saved: 1540, lasting: 500 });
  });

  it("splits what can be spent into investments, cash and the pension fund, less what cards owe", async () => {
    const { pools, investable, netWorth, costUnknown, paidInUnknown } = await read({
      accounts: [
        account("bank", "cash", 5_000),
        account("broker", "investments", 20_000, { costBasis: 15_000 }),
        account("fund", "pension", 9_000, { costBasis: 8_000 }),
        account("home", "property", 300_000),
        account("bond", "other", 700, { liquid: true }),
      ],
      debts: [loan("credit", monthsTo(NOW, 24), 0, 1_000), loan("mortgage", monthsTo(NOW, 24), 400)],
    });
    expect(pools).toEqual({ investments: 20_000, cost: 15_000, cash: 4_700, fund: 9_000, fundPaidIn: 8_000 });
    expect(investable.at(-1)).toEqual({ month: NOW, value: 33_700 });
    expect(netWorth).toBe(12_000_000);
    expect([costUnknown, paidInUnknown]).toEqual([false, false]);
  });

  it("sells to pay cards that owe more than the cash there is", async () => {
    const { pools } = await read({
      accounts: [account("broker", "investments", 20_000, { costBasis: 10_000 })],
      debts: [loan("credit", [NOW], 0, 5_000)],
    });
    expect(pools).toMatchObject({ investments: 15_000, cost: 7_500, cash: 0 });
  });

  it("says when a cost is not known, and counts no gain there", async () => {
    const result = await read({ accounts: [account("a", "investments", 100), account("b", "pension", 200)] });
    expect(result).toMatchObject({
      costUnknown: true,
      paidInUnknown: true,
      pools: { cost: 100, fundPaidIn: 200 },
    });
  });

  it("knows the instalments paid and still to pay, and never takes a card for a loan", async () => {
    const debts = [
      loan("mortgage", [...last, NOW, "2030-02", "2030-03"], 400),
      loan("loan", ["2030-02"], 50),
      loan("credit", last, 70),
    ];
    const expenses = last.map((month) => ({ month, total: 1000, fixed: 600 }));
    const inside = await read({ expenses, debts });
    expect(inside.outgoings.at(-1)).toEqual({ month: "2029-12", total: 1000, fixed: 600, loans: 400 });
    expect([...inside.instalments]).toEqual([
      ["2030-02", 450],
      ["2030-03", 400],
    ]);
    const apart = await read({ expenses, debts }, false);
    expect(apart.outgoings.at(-1)).toEqual({ month: "2029-12", total: 1400, fixed: 1000, loans: 400 });
  });

  it("is empty for an empty instance", async () => {
    const result = await read({ expenses: [], income: [], accounts: [] });
    expect(result).toMatchObject({ outgoings: [], balance: [], investable: [] });
    expect(result.pools).toEqual({ investments: 0, cost: 0, cash: 0, fund: 0, fundPaidIn: 0 });
  });
});
