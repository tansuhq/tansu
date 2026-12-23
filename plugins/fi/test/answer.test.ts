import { describe, expect, it } from "vitest";
import type { Answer } from "../src/answer.ts";
import { account, ask, DATES, household, type Invented, RULES } from "./helpers.ts";

const answer = (config: Record<string, unknown> = DATES, invented: Invented = {}, query: Record<string, string> = {}) =>
  ask<Answer>(config, { ...household(invented), ...RULES }, query);

describe("GET simulation", () => {
  it("answers with the parameters it used, the observed ones filled in", async () => {
    const result = await answer();
    expect(result).toMatchObject({ problems: [], missing: [], warnings: [], growth: { rate: 0, years: 1 } });
    expect(result.parameters).toMatchObject({ ...DATES, monthlySavings: 150_000, incomeAfterWork: 0 });
    expect(result.instance).toEqual({ baseCurrency: "EUR", currencyExponent: 2, numberLocale: "en-US" });
  });

  it("warns about what it could not know", async () => {
    const accounts = [account("a", "investments", 1_000), account("b", "pension", 1_000)];
    expect((await answer(DATES, { accounts })).warnings).toEqual(["costUnknown", "paidInUnknown", "membershipUnknown"]);
    const known = [account("b", "pension", 1_000, { costBasis: 900 })];
    expect((await answer({ ...DATES, fundSince: "2020-01" }, { accounts: known })).warnings).toEqual([]);
  });

  it("names the data a new instance lacks", async () => {
    const result = await answer(DATES, { expenses: [], income: [], accounts: [] });
    expect(result.problems).toEqual([
      { input: "expenses", reason: "missing" },
      { input: "assets", reason: "missing" },
    ]);
    expect(result.growth).toBeNull();
  });

  it("names the rules nobody gives", async () => {
    expect((await ask<Answer>(DATES, household())).missing).toEqual(Object.keys(RULES));
  });
});
