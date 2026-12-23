import { describe, expect, it } from "vitest";
import type { Household } from "../src/household.ts";
import { asOf, runway, trajectory } from "../src/trajectory.ts";
import { monthsTo } from "./helpers.ts";

const months = monthsTo("2029-12", 12);
const HOUSEHOLD: Household = {
  now: "2029-12",
  outgoings: months.map((month) => ({ month, total: 100_000, fixed: 50_000, loans: 0 })),
  balance: months.map((month) => ({ month, saved: 200_000, lasting: 0 })),
  investable: months.map((month) => ({ month, value: 10_000_000 })),
  pools: { investments: 10_000_000, cost: 10_000_000, cash: 0, fund: 0, fundPaidIn: 0 },
  netWorth: 10_000_000,
  instalments: new Map(),
  costUnknown: false,
  paidInUnknown: false,
};
const FLAT = { withdrawalRate: 0.04, investmentReturn: 0, expenseGrowth: 0, monthlySavings: null };

describe("the trajectory", () => {
  it("projects at today's pace and stops at the crossing", () => {
    // Twelve months of 1,000.00 at 4% ask for 300,000.00: 2,000.00 a month from 100,000.00 takes 100.
    const result = trajectory(HOUSEHOLD, FLAT);
    expect(result?.progress).toBeCloseTo(1 / 3);
    expect(result?.reached).toBe("2038-04");
    expect(result?.months.at(-1)).toEqual({
      month: "2038-04",
      investable: 30_000_000,
      target: 30_000_000,
      projected: true,
    });
    expect(result?.months.filter(({ projected }) => !projected)).toHaveLength(12);
  });

  it("takes the savings it is given over the observed ones", () => {
    expect(trajectory(HOUSEHOLD, { ...FLAT, monthlySavings: 400_000 })?.reached).toBe("2034-02");
  });

  it("never reaches a target that runs faster, and says so after fifty years", () => {
    const result = trajectory(HOUSEHOLD, { ...FLAT, expenseGrowth: 0.1 });
    expect(result?.reached).toBeNull();
    expect(result?.months).toHaveLength(12 + 600);
  });

  it("projects nothing for a household that goes nowhere", () => {
    const result = trajectory(HOUSEHOLD, { ...FLAT, monthlySavings: -1 });
    expect(result).toMatchObject({ reached: null });
    expect(result?.months).toHaveLength(12);
  });

  it("remembers a target already reached", () => {
    const rich = { ...HOUSEHOLD, investable: months.map((month, i) => ({ month, value: i < 5 ? 1 : 30_000_000 })) };
    const result = trajectory(rich, FLAT);
    expect(result).toMatchObject({ progress: 1, reached: "2029-06" });
    expect(result?.months).toHaveLength(12);
  });

  it("carries the last level into a month still in progress, and starts with the first one known", () => {
    const early = { ...HOUSEHOLD, investable: monthsTo("2030-01", 20).map((month) => ({ month, value: 10_000_000 })) };
    const actual = trajectory(early, FLAT)?.months.filter(({ projected }) => !projected);
    expect(actual?.[0]?.month).toBe("2029-01");
    expect(actual?.at(-1)).toMatchObject({ month: "2030-01", target: 30_000_000 });
  });

  it("is null without a month that has both sides", () => {
    expect(trajectory({ ...HOUSEHOLD, outgoings: [] }, FLAT)).toBeNull();
    expect(trajectory(asOf(HOUSEHOLD, "2028-01"), FLAT)).toBeNull();
  });
});

describe("the runway", () => {
  const long = monthsTo("2029-12", 14);
  const row = (fixed: number) => ({
    outgoings: long.map((month) => ({ month, total: 200_000, fixed, loans: 0 })),
    investable: long.map((month) => ({ month, value: 6_000_000 })),
  });

  it("divides what can be spent by the level of spending, from the twelfth month on", () => {
    const result = runway(row(100_000));
    expect(result.map(({ month }) => month)).toEqual(long.slice(11));
    expect(result[0]).toEqual({ month: "2029-10", total: 30, fixed: 60 });
  });

  it("has no figure for a level of nothing", () => {
    expect(runway(row(0))[0]).toEqual({ month: "2029-10", total: 30, fixed: null });
  });
});
