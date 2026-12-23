import { addMonths, type MonthRange, monthsInRange } from "@tansuhq/contracts";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { caller, seed, start } from "./helpers.ts";

let harness: Harness;
afterEach(() => harness.close());
const { get } = caller(() => harness);
const run = async (name: string, input: object = {}) => {
  const outcome = await harness.runTool(name, input);
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`, { cause: outcome.error });
  return outcome.value;
};

const NOW = "2030-05";
const now = `${NOW}-10T12:00:00Z`;
/** The same total every month from `first` on. */
const monthly = (first: string, total: number, extra: object) => ({
  series: (range: MonthRange) =>
    [...monthsInRange(range)].map((month) => ({
      ...{ month, status: month < first ? "none" : month < NOW ? "complete" : "partial" },
      ...{ total: month < first ? 0 : total, ...extra },
    })),
});
const providers = {
  "monthly-income@1": { ...monthly("2030-01", 200_000, { bySource: [] }), sources: () => [] },
  "monthly-expenses@1": monthly("2030-03", 150_000, { fixed: 0, byCategory: [] }),
  "liabilities@1": {
    list: (range: MonthRange) => [
      {
        ...{ id: "1", name: "Car loan", kind: "loan" },
        schedule: [...monthsInRange(range)].map((month) => ({
          ...{ month, balance: 300_000, payment: 10_000, interest: 0, projected: month > NOW },
        })),
      },
    ],
  },
};
const accounts = [
  { name: "Conto", class: "cash" as const, liquid: true, balances: [{ month: "2030-04", balance: 100_000 }] },
  {
    ...{ name: "Casa", class: "property" as const, liquid: false },
    balances: [
      { month: "2029-05", balance: 800_000 },
      { month: "2030-05", balance: 900_000, costBasis: 700_000 },
    ],
  },
];

describe("overview", () => {
  it("puts the household on one page", async () => {
    harness = await start({ now, providers });
    seed(harness, accounts);
    expect(await run("overview")).toEqual({
      currency: "EUR",
      month: NOW,
      netWorth: { now: "7000.00", monthBefore: "6000.00", yearBefore: "5000.00" },
      assets: "10000.00",
      assetsByClass: [
        { class: "cash", amount: "1000.00", share: 0.1 },
        { class: "property", amount: "9000.00", share: 0.9 },
      ],
      liquid: "1000.00",
      accounts: [
        { name: "Conto", class: "cash", plugin: "net-worth", balance: "1000.00" },
        { name: "Casa", class: "property", plugin: "net-worth", balance: "9000.00", paidIn: "7000.00" },
      ],
      debts: "3000.00",
      debtList: [{ name: "Car loan", kind: "loan", owed: "3000.00", paidThisMonth: "100.00" }],
      // Only March and April have both.
      lastTwelveMonths: { months: 2, income: "4000.00", expenses: "3000.00", saved: "1000.00", savingRate: 0.25 },
      notAvailable: [],
    });
    expect(await (await get("/kpi/now")).json()).toEqual({ value: 700_000, previous: 500_000 });
  });

  it("names what no plugin knows, and has nothing to say of an empty household", async () => {
    harness = await start({ now });
    expect(await run("overview")).toMatchObject({
      netWorth: { now: null, monthBefore: null, yearBefore: null },
      accounts: [],
      debtList: [],
      lastTwelveMonths: null,
      notAvailable: ["income", "expenses", "debts"],
    });
  });
});

describe("series", () => {
  const months = async (input: object) => (await run("series", input)).months as Record<string, unknown>[];

  it("follows net worth and its classes, as the charts do", async () => {
    harness = await start({ now, providers });
    seed(harness, accounts);
    const rows = await months({ metric: "net_worth", from: "2030-04", to: "2031-12" });
    expect(rows).toEqual([
      { month: "2030-04", partial: false, netWorth: "6000.00", assets: "9000.00", debts: "3000.00" },
      { month: NOW, partial: true, netWorth: "7000.00", assets: "10000.00", debts: "3000.00" },
    ]);
    expect(await months({ metric: "net_worth" })).toHaveLength(12);
    expect(await months({ metric: "assets_by_class", from: "2030-03" })).toEqual([
      { month: "2030-03", partial: false, property: "8000.00" },
      { month: "2030-04", partial: false, cash: "1000.00", property: "8000.00" },
      { month: NOW, partial: true, cash: "1000.00", property: "9000.00" },
    ]);
  });

  it("follows debts into the future", async () => {
    harness = await start({ now, providers });
    const rows = await months({ metric: "debts", from: NOW, to: addMonths(NOW, 1) });
    expect(rows).toEqual([
      { month: NOW, owed: "3000.00", paid: "100.00", projected: false },
      { month: "2030-06", owed: "3000.00", paid: "100.00", projected: true },
    ]);
  });

  it("leaves a month nobody recorded empty", async () => {
    harness = await start({ now, providers });
    const asked = { from: "2030-02", to: "2030-03" };
    expect(await months({ metric: "savings", ...asked })).toEqual([
      { month: "2030-02", partial: false, income: "2000.00", expenses: null, saved: null, savingRate: null },
      { month: "2030-03", partial: false, income: "2000.00", expenses: "1500.00", saved: "500.00", savingRate: 0.25 },
    ]);
    expect(await months({ metric: "expenses", ...asked })).toEqual([
      { month: "2030-02", partial: false, expenses: null },
      { month: "2030-03", partial: false, expenses: "1500.00" },
    ]);
    expect((await months({ metric: "income" })).at(-1)).toEqual({ month: NOW, partial: true, income: "2000.00" });
  });

  it.each([
    [{ metric: "savings" }, /refused: no installed plugin knows the household's savings/],
    [{ metric: "debts" }, /no installed plugin knows the household's debts/],
    [{ metric: "net_worth", from: "2031-01" }, /from is after to/],
    [{ metric: "net_worth", from: "1950-01" }, /at most 600 months/],
    [{ metric: "horoscope" }, /invalid_input/],
  ])("refuses %o", async (input, message) => {
    harness = await start({ now });
    await expect(run("series", input)).rejects.toThrow(message);
  });
});
