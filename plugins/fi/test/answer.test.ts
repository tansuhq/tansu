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

  it("shows progress, the forecast and a year ago, whenever work ends", async () => {
    const result = await answer({});
    expect(result.simulation).toBeNull();
    // 12 × 1,000.00 at 4% is 300,000.00, and there are 100,000.00.
    expect(result.kpis).toMatchObject({ netWorth: 12_000_000, investable: 10_000_000 });
    expect(result.kpis?.progress).toBeCloseTo(1 / 3);
    expect(result.kpis?.progressYearAgo).toBeCloseTo(1 / 3);
    expect(result.kpis?.reached).toBe(result.trajectory?.months.at(-1)?.month);
    expect(result.runway?.at(-1)).toEqual({ month: "2029-12", total: 100, fixed: 100 });
  });

  it("takes the tax on the gains so far off the monthly withdrawal", async () => {
    const accounts = [account("broker", "investments", 10_000_000, { costBasis: 6_000_000 })];
    // 4% of 100,000.00 less a quarter of 40,000.00, over twelve months.
    expect((await answer({}, { accounts })).kpis?.withdrawal).toBe(30_000);
  });

  it("follows the assets without income: fixed spending, no pension, the fund as the rules free it", async () => {
    const expenses = monthsTo("2029-12", 24).map((month) => ({ month, total: 100_000, fixed: 50_000 }));
    const flat = { investmentReturn: 0, expenseGrowth: 0, fundReturn: 0 };
    const accounts = [account("bank", "cash", 1_000_000)];
    expect((await answer(flat, { expenses, accounts })).withoutIncome).toEqual({ depleted: "2031-09" });
    // Half of 10,000.00 after twelve months, less 12%: another eight months and a bit.
    const fund = account("fund", "pension", 1_000_000, { costBasis: 1_000_000 });
    expect((await answer(flat, { expenses, accounts: [...accounts, fund] })).withoutIncome).toEqual({
      depleted: "2032-06",
    });
  });

  it("says nothing about life without income while no spending is marked fixed", async () => {
    const expenses = monthsTo("2029-12", 24).map((month) => ({ month, total: 100_000, fixed: 0 }));
    expect((await answer({}, { expenses })).withoutIncome).toBeNull();
  });

  it("shows nothing at all while a shared input cannot be used (rule 26)", async () => {
    const result = await answer(DATES, {}, { withdrawalRate: "0" });
    expect(result).toMatchObject({ simulation: null, kpis: null, trajectory: null, runway: null, withoutIncome: null });
  });

  it("never projects the growth it observed (rule 26)", async () => {
    const rising = monthsTo("2029-12", 48).map((month, i) => ({ month, total: 50_000 * 1.1 ** Math.floor(i / 12) }));
    const expenses = rising.map(({ month, total }) => ({ month, total: Math.round(total) }));
    const result = await answer({ ...DATES, expenseGrowth: 0 }, { expenses });
    expect(result.growth?.rate).toBeCloseTo(0.1, 3);
    const targets = result.trajectory?.months.filter(({ projected }) => projected).map(({ target }) => target);
    expect(new Set(targets).size).toBe(1);
  });
});
