import { readFileSync } from "node:fs";
import { addMonths, monthsBetween } from "@tansuhq/contracts";
import { describe, expect, it } from "vitest";
import type { Household } from "../src/household.ts";
import { currentLevel } from "../src/level.ts";
import { planFund } from "../src/rules.ts";
import { type SimulationInput, simulate } from "../src/simulate.ts";
import { runway, trajectory } from "../src/trajectory.ts";
import * as fixture from "./parity-fixture.ts";

// One invented household through the predecessor's engine and this one. Its
// answers were recorded once in parity-snapshot.json, because its code stays
// in its own repository (ADR 0017). Where the two differ by design, the inputs
// below work around it, and a comment says how.

type Row = [month: string, ...amounts: number[]];
type Snapshot = {
  simulations: Record<
    string,
    { months: Row[]; depleted: string | null; fundIncomeFrom: string | null; redemptions: string[] }
  >;
  trajectory: { progress: number; reached: string; months: Row[] };
  runway: { month: string; total: number; fixed: number };
  withoutIncome: { depleted: string };
};
const snapshot = JSON.parse(readFileSync(new URL("parity-snapshot.json", import.meta.url), "utf8")) as Snapshot;

const { LAST, LOAN, POOLS, RATES, WORK_ENDS, END, PENSION } = fixture;
const spending = (field: "total" | "fixed") =>
  (currentLevel(fixture.SPENDING.map((row) => row[field])) as number) - LOAN.payment;
const windows = [
  // Two years without work, ten years or less before the state pension.
  { kind: "early-income", from: "2038-08", months: monthsBetween("2038-08", PENSION[0]?.from as string), share: 1 },
  { kind: "redemption", from: addMonths(WORK_ENDS, 12), months: null, share: 0.5 },
  { kind: "redemption", from: addMonths(WORK_ENDS, 48), months: null, share: 1 },
  { kind: "at-retirement", from: PENSION[0]?.from as string, months: null, share: 1 },
] as const;
const years = Array.from({ length: 100 }, (_, i) => 2029 + i);

const BASE: Omit<SimulationInput, "fundPlan"> = {
  now: LAST,
  end: END,
  workEnds: WORK_ENDS,
  pools: POOLS,
  monthlySavings: fixture.SAVINGS,
  fundContribution: fixture.FUND_CONTRIBUTION + (fixture.GROSS_SALARY * 0.0691) / 12,
  spending: spending("total"),
  instalments: new Map(
    Array.from({ length: monthsBetween(LAST, LOAN.ends) }, (_, i) => [addMonths(LAST, i + 1), LOAN.payment]),
  ),
  otherIncome: 0,
  pension: PENSION,
  inflation: 0,
  expenseGrowth: RATES.expenseGrowth,
  investmentReturn: RATES.investmentReturn,
  fundReturn: RATES.fundReturn,
  gainsTax: new Map(years.map((year) => [year, 0.26])),
  fundReturnsTax: 0.2,
  // The predecessor counts membership in fractions of a year.
  payoutTax: (month) => Math.max(0.09, 0.15 - 0.003 * Math.max(0, monthsBetween(fixture.FUND_SINCE, month) / 12 - 15)),
};

/** Two minor units: each engine rounds on its own. */
const close = (actual: Row[], expected: Row[]) => {
  expect(actual.map(([month]) => month)).toEqual(expected.map(([month]) => month));
  for (const [i, [month, ...amounts]] of expected.entries())
    for (const [j, amount] of amounts.entries())
      expect(Math.abs((actual[i]?.[j + 1] as number) - amount), `${month}, column ${j}`).toBeLessThanOrEqual(2);
};

describe("parity with the predecessor", () => {
  it.each(Object.entries(fixture.SCENARIOS))("simulates %s as it did", (name, scenario) => {
    const { investments } = scenario;
    const result = simulate({
      ...BASE,
      pools: { ...POOLS, investments, cost: Math.min(investments, POOLS.cost) },
      fundPlan: planFund(windows, scenario, { now: LAST, workEnds: WORK_ENDS, end: END }),
    });
    const expected = snapshot.simulations[name] as Snapshot["simulations"][string];
    close(
      result.months
        .filter(({ month }) => fixture.sampled(month))
        .map((row) => [row.month, row.investments, row.cash, row.fund]),
      expected.months,
    );
    expect(result.depleted).toBe(expected.depleted);
    expect(result.redemptions).toEqual(expected.redemptions);
    // It marked early income only.
    if (scenario.earlyIncome) expect(result.fundIncomeFrom).toBe(expected.fundIncomeFrom);
  });

  const household: Household = {
    now: LAST,
    outgoings: fixture.SPENDING.map((row) => ({ ...row, loans: LOAN.payment })),
    balance: fixture.INCOME.map(({ month, total }, i) => ({
      month,
      saved: total - (fixture.SPENDING[i]?.total ?? 0),
      lasting: 0,
    })),
    investable: fixture.INVESTABLE,
    pools: POOLS,
    netWorth: null,
    instalments: new Map(),
    costUnknown: false,
    paidInUnknown: false,
  };

  it("follows the same trajectory to the same month", () => {
    const result = trajectory(household, { ...RATES, monthlySavings: null });
    expect(result?.progress).toBeCloseTo(snapshot.trajectory.progress, 6);
    expect(result?.reached).toBe(snapshot.trajectory.reached);
    close(
      (result?.months ?? [])
        .filter(({ month }) => fixture.sampled(month))
        .map((row) => [row.month, row.investable, row.target]),
      snapshot.trajectory.months,
    );
  });

  it("gives the same runway", () => {
    const { month, total, fixed } = snapshot.runway;
    const last = runway(household).at(-1);
    expect(last?.month).toBe(month);
    expect(last?.total).toBeCloseTo(total, 6);
    expect(last?.fixed).toBeCloseTo(fixed, 6);
  });

  it("runs out without income in the same month, when everything grows and no sale is taxed as there", () => {
    const { depleted } = simulate({
      ...BASE,
      workEnds: LAST,
      end: addMonths(LAST, 480),
      pools: { ...POOLS, investments: 8_000_000, cost: 8_000_000, cash: 0 },
      spending: spending("fixed"),
      pension: [],
      gainsTax: new Map(),
      fundPlan: {
        payout: null,
        redemptions: [
          { month: addMonths(LAST, 12), share: 0.5 },
          { month: addMonths(LAST, 48), share: 1 },
        ],
      },
    });
    expect(depleted).toBe(snapshot.withoutIncome.depleted);
  });
});
