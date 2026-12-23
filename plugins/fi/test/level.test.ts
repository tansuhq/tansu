import { describe, expect, it } from "vitest";
import { currentLevel, observedGrowth, recentLevel } from "../src/level.ts";
import { monthsTo } from "./helpers.ts";

describe("the recent level (rule 26)", () => {
  it("leaves a constant series as it is, and has none for an empty one", () => {
    expect(recentLevel([100, 100, 100])).toEqual([100, 100, 100]);
    expect(currentLevel([])).toBeNull();
  });

  it("moves towards a new level without passing it", () => {
    const level = currentLevel([...Array(12).fill(100), ...Array(12).fill(200)]);
    expect(level).toBeGreaterThan(150);
    expect(level).toBeLessThan(200);
  });

  it("does not see the seasons once they repeat", () => {
    const year = [90, 80, 100, 110, 95, 120, 140, 180, 100, 90, 95, 200];
    const levels = recentLevel([...year, ...year, ...year, ...year]);
    const mean = year.reduce((sum, value) => sum + value, 0) / 12;
    for (const level of levels.slice(-12)) expect(Math.abs(level - mean)).toBeLessThan(0.1);
  });
});

describe("the observed growth", () => {
  const months = monthsTo("2029-12", 48);

  it("is the yearly rate over three years of twelve-month totals", () => {
    const growth = observedGrowth(months.map((month, i) => ({ month, value: 100 * 1.02 ** Math.floor(i / 12) })));
    expect(growth?.years).toBe(3);
    expect(growth?.rate).toBeCloseTo(0.02, 10);
  });

  it("measures the years there are, and needs two full ones", () => {
    const flat = (count: number) => observedGrowth(months.slice(0, count).map((month) => ({ month, value: 1 })));
    expect(flat(24)).toEqual({ rate: 0, years: 1 });
    expect(flat(23)).toBeNull();
    expect(flat(0)).toBeNull();
  });

  it("has nothing to say from a year that cost nothing", () => {
    expect(observedGrowth(months.map((month, i) => ({ month, value: i < 12 ? 0 : 100 })))).toBeNull();
  });
});
