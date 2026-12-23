import type { Month } from "@tansuhq/contracts";
import { describe, expect, it } from "vitest";
import { type SimulationInput, simulate } from "../src/simulate.ts";

// A world without growth, so that every figure checks by hand.
const FLAT: SimulationInput = {
  now: "2030-12",
  end: "2045-12",
  workEnds: "2030-12",
  pools: { investments: 100_000_000, cost: 100_000_000, cash: 0, fund: 4_800_000, fundPaidIn: 4_800_000 },
  monthlySavings: 0,
  fundContribution: 0,
  spending: 100_000,
  instalments: new Map(),
  otherIncome: 0,
  pension: [{ from: "2035-01", monthly: 200_000 }],
  expenseGrowth: 0,
  inflation: 0,
  investmentReturn: 0,
  fundReturn: 0,
  gainsTax: new Map(),
  fundReturnsTax: 0,
  payoutTax: () => 0.1,
  fundPlan: { payout: { from: "2031-01", to: "2034-12", share: 1 }, redemptions: [] },
};
const run = (more: Partial<SimulationInput> = {}) => simulate({ ...FLAT, ...more });
const at = (result: ReturnType<typeof simulate>, month: Month) => result.months.find((row) => row.month === month);
const only = (pools: Partial<SimulationInput["pools"]>) => ({
  pools: { investments: 0, cost: 0, cash: 0, fund: 0, fundPaidIn: 0, ...pools },
  pension: [],
  fundPlan: { payout: null, redemptions: [] },
});

describe("the simulation", () => {
  it("starts from today as it is, and runs to the last month asked for", () => {
    const { months, depleted } = run();
    expect(months[0]).toEqual({
      month: "2030-12",
      investments: 100_000_000,
      cash: 0,
      fund: 4_800_000,
      spent: null,
      sources: null,
    });
    expect(months).toHaveLength(181);
    expect(months.at(-1)?.month).toBe("2045-12");
    expect(depleted).toBeNull();
  });

  it("pays the fund's early income in equal parts and empties it by the state pension", () => {
    const result = run();
    // 48,000.00 over 48 months, less 10%.
    expect(at(result, "2031-01")).toMatchObject({
      fund: 4_700_000,
      spent: 100_000,
      sources: { fund: 90_000, investments: 10_000, pension: 0, cash: 0, other: 0 },
    });
    expect(at(result, "2034-11")?.fund).toBe(100_000);
    expect(at(result, "2034-12")?.fund).toBe(0);
    expect(at(result, "2035-01")?.sources).toMatchObject({ pension: 200_000, fund: 0, investments: 0 });
    expect(result.fundIncomeFrom).toBe("2031-01");
  });

  it("pays the fund from the state pension to the end when there is no early income", () => {
    const result = run({ fundPlan: { payout: { from: "2035-01", to: "2045-12", share: 1 }, redemptions: [] } });
    expect(at(result, "2034-12")?.fund).toBe(4_800_000);
    expect(at(result, "2045-12")?.fund).toBe(0);
  });

  it("puts savings and contributions in until work ends, and shows no sources until then", () => {
    const fundPlan = { payout: { from: "2031-07", to: "2034-12", share: 1 }, redemptions: [] };
    const result = run({ workEnds: "2031-06", monthlySavings: 50_000, fundContribution: 10_000, fundPlan });
    expect(at(result, "2031-06")).toEqual({
      month: "2031-06",
      investments: 100_300_000,
      cash: 0,
      fund: 4_860_000,
      spent: null,
      sources: null,
    });
    expect(at(result, "2031-07")?.sources).not.toBeNull();
  });

  it("takes from the savings while work does not pay for life", () => {
    const result = run({
      ...only({ cash: 30_000, investments: 40_000, cost: 40_000 }),
      workEnds: "2040-12",
      monthlySavings: -20_000,
    });
    expect(at(result, "2031-02")).toMatchObject({ cash: 0, investments: 30_000 });
    expect(result.depleted).toBe("2031-04");
  });

  it("stops in the month nothing is left", () => {
    const result = run(only({ investments: 1_000_000, cost: 1_000_000 }));
    expect(result.depleted).toBe("2031-10");
    expect(result.months.at(-1)).toMatchObject({ month: "2031-10", investments: 0 });
  });

  it("spends the cash first, then sells enough to pay the tax too", () => {
    const result = run({
      ...only({ cash: 40_000, investments: 1_000_000, cost: 500_000 }),
      gainsTax: new Map([[2031, 0.25]]),
    });
    // 60,000 missing, half of a sale is gain and pays a quarter: 60,000 / 0.875.
    expect(at(result, "2031-01")?.sources).toMatchObject({ cash: 40_000, investments: 68_571 });
    expect(at(result, "2031-01")).toMatchObject({ cash: 0, investments: 931_429 });
  });

  it("invests what is left over", () => {
    const result = run({ otherIncome: 130_000, ...only({ cash: 5_000 }) });
    expect(at(result, "2031-02")).toMatchObject({ cash: 5_000, investments: 60_000 });
    expect(at(result, "2031-02")?.sources).toMatchObject({ other: 130_000, cash: 0 });
  });

  it("drops a loan's instalment when it ends, and never makes it grow", () => {
    const instalments = new Map([
      ["2031-01", 40_000],
      ["2031-12", 40_000],
    ]);
    const result = run({ instalments, expenseGrowth: 0.1 });
    expect(at(result, "2031-12")?.spent).toBe(150_000);
    expect(at(result, "2032-12")?.spent).toBe(121_000);
  });

  it("raises the pension with prices, from today's to each month's", () => {
    const result = run({ inflation: 0.02 });
    expect(at(result, "2035-12")?.sources?.pension).toBe(Math.round(200_000 * 1.02 ** 5));
  });

  it("taxes the fund's returns as they come, and stops its growth at the first payout", () => {
    const fundPlan = { payout: { from: "2032-01", to: "2032-12", share: 1 }, redemptions: [] };
    const taxed = run({ fundReturn: 0.05, fundReturnsTax: 0.2, fundPlan });
    const free = run({ fundReturn: 0.05, fundPlan });
    const grown = at(taxed, "2031-12")?.fund as number;
    expect(grown).toBeGreaterThan(4_800_000);
    expect(grown).toBeLessThan(at(free, "2031-12")?.fund as number);
    expect(at(taxed, "2032-06")?.fund).toBe(Math.round(grown / 2));
    // Only what was paid in is taxed: the returns were already.
    const first = at(taxed, "2032-01")?.sources?.fund as number;
    expect(first).toBeGreaterThan((grown / 12) * 0.9);
    expect(first).toBeLessThan(grown / 12);
  });

  it("redeems the fund in parts, before any income from it", () => {
    const redemptions = [
      { month: "2031-12", share: 0.5 },
      { month: "2034-12", share: 1 },
    ];
    const result = run({ fundPlan: { payout: { from: "2035-01", to: "2045-12", share: 1 }, redemptions } });
    expect(at(result, "2031-12")).toMatchObject({ fund: 2_400_000, sources: { fund: 2_160_000 } });
    expect(at(result, "2034-12")).toMatchObject({ fund: 0, sources: { fund: 2_160_000 } });
    expect(result).toMatchObject({ redemptions: ["2031-12", "2034-12"], fundIncomeFrom: null });
  });
});
