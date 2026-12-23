import { describe, expect, it } from "vitest";
import type { Answer } from "../src/answer.ts";
import { account, ask, DATES, household, type Invented, loan, monthsTo, NOW, RULES } from "./helpers.ts";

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

  it("simulates from today to the end, with the rules' own assumptions", async () => {
    const { simulation, assumptions } = await answer({ ...DATES, simulationEnds: "2045-12" });
    expect(simulation?.months[0]?.month).toBe(NOW);
    expect(simulation?.months.at(-1)?.month).toBe("2045-12");
    expect(simulation?.months.find(({ sources }) => sources)?.month).toBe("2031-01");
    expect(assumptions).toEqual([{ label: "test:assumption", value: "42" }]);
  });

  it.each([
    [{ simulationEnds: "2060-12" }, {}, "workEnds"],
    [{ workEnds: "2030-12" }, {}, "simulationEnds"],
    [DATES, { withdrawalRate: "9" }, "withdrawalRate"],
    [DATES, { investmentReturn: "x" }, "investmentReturn"],
  ])("simulates nothing while an input cannot be used: %o %o (rule 26)", async (config, query, input) => {
    const result = await answer(config, {}, query);
    expect(result.problems.map((problem) => problem.input)).toEqual([input]);
    expect(result.simulation).toBeNull();
  });

  it.each([{ expenses: [] }, { accounts: [] }])("simulates nothing without its data (rule 26)", async (invented) => {
    expect((await answer(DATES, invented)).simulation).toBeNull();
  });

  it("applies a slider to that answer alone", async () => {
    const at = (result: Answer) => result.simulation?.months.find(({ sources }) => sources)?.month;
    expect(at(await answer(DATES, {}, { workEnds: "2035-03" }))).toBe("2035-04");
    expect(at(await answer())).toBe("2031-01");
  });

  it("counts a loan's instalments until they end, and not in what grows", async () => {
    const debts = [loan("mortgage", monthsTo("2031-06", 60), 40_000)];
    const { simulation } = await answer({ ...DATES, expenseGrowth: 0 }, { debts });
    const spent = (month: string) => simulation?.months.find((row) => row.month === month)?.spent;
    expect([spent("2031-06"), spent("2031-07")]).toEqual([100_000, 60_000]);
  });

  it("taxes the fund's payout by the whole years since its first month", async () => {
    const accounts = [
      account("fund", "pension", 6_000_000, { costBasis: 6_000_000 }),
      account("bank", "cash", 9_000_000),
    ];
    const paid = async (more: Record<string, unknown>) =>
      (await answer({ ...DATES, fundReturn: 0, ...more }, { accounts })).simulation?.months.find(
        ({ month }) => month === "2035-01",
      )?.sources?.fund;
    // 60,000.00 over 60 months, at 12% and at 6%.
    expect(await paid({ fundSince: "2020-01" })).toBe(88_000);
    expect(await paid({ fundSince: "2014-12" })).toBe(94_000);
    expect(await paid({})).toBe(88_000);
  });

  it("runs without a country pack: no taxes, no pensions", async () => {
    const { simulation } = await ask<Answer>(DATES, household());
    expect(simulation?.months.every(({ sources }) => !sources || sources.pension === 0)).toBe(true);
  });
});
