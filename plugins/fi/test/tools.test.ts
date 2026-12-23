import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import type { Answer } from "../src/answer.ts";
import { AMOUNTS, FLAGS, MONTHS, RATES } from "../src/parameters.ts";
import { ask, DATES, household, RULES, start } from "./helpers.ts";

const harnesses: Harness[] = [];
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.close();
});
const run = async (input: object = {}, ...given: Parameters<typeof start>) => {
  const harness = await start(...given);
  harnesses.push(harness);
  const outcome = await harness.runTool("projection", input);
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`, { cause: outcome.error });
  return outcome.value;
};

describe("the projection tool", () => {
  it("answers the page's figures", async () => {
    const [tool, page] = [await run(), await ask<Answer>(DATES, { ...household(), ...RULES })];
    expect(tool).toMatchObject({
      currency: "EUR",
      month: page.now,
      problems: [],
      rulesNobodyProvides: [],
      parameters: { work_ends: "2030-12", monthly_savings: "1500.00", withdrawal_rate: 0.04 },
      independence: { investable: "100000.00", reached: page.kpis?.reached, reachedYearAgo: page.kpis?.reachedYearAgo },
      withoutIncome: page.withoutIncome,
      simulation: { depleted: page.simulation?.depleted, assumptions: [{ label: "test:assumption", value: "42" }] },
    });
    expect((tool.independence as { progress: number }).progress).toBeCloseTo(page.kpis?.progress ?? -1, 4);
    expect(tool.simulation).not.toHaveProperty("years");
  });

  it("takes what the sliders take, in units of the currency, for that answer alone", async () => {
    const input = { monthly_savings: 2_500.5, work_ends: "2035-03", early_income: false, investment_return: 0.02 };
    const query = { monthlySavings: "250050", workEnds: "2035-03", earlyIncome: "false", investmentReturn: "0.02" };
    const [tool, page] = [await run(input), await ask<Answer>(DATES, { ...household(), ...RULES }, query)];
    expect(tool).toMatchObject({
      parameters: { ...input, monthly_savings: "2500.50" },
      independence: { reached: page.kpis?.reached },
      simulation: { depleted: page.simulation?.depleted },
    });
    expect((await run()).parameters).toMatchObject({ work_ends: "2030-12", monthly_savings: "1500.00" });
  });

  it("gives the assets at each year's end on request", async () => {
    const { simulation } = await run({ by_year: true, simulation_ends: "2032-06" });
    const { years, lastMonth } = simulation as { years: { month: string }[]; lastMonth: { month: string } };
    expect(years.map(({ month }) => month)).toEqual(["2030-12", "2031-12"]);
    expect(lastMonth.month).toBe("2032-06");
  });

  it("says which input is missing, and guesses nothing (rule 26)", async () => {
    expect(await run({}, {})).toMatchObject({
      problems: [
        { input: "work_ends", reason: "missing" },
        { input: "simulation_ends", reason: "missing" },
      ],
      simulation: null,
    });
    const empty = await run({}, DATES, household({ expenses: [], income: [], accounts: [] }));
    expect(empty).toMatchObject({ independence: null, runwayMonths: null, simulation: null });
    expect(empty.rulesNobodyProvides).toEqual(Object.keys(RULES));
  });

  it("refuses a value outside a slider's range, and a parameter there is not", async () => {
    await expect(run({ withdrawal_rate: 4 })).rejects.toThrow(/invalid_input.*withdrawal_rate/s);
    await expect(run({ gross_salary: -1 })).rejects.toThrow(/invalid_input/);
    await expect(run({ workEnds: "2031-01" })).rejects.toThrow(/invalid_input.*workEnds/s);
  });

  it("describes every parameter of the page", async () => {
    const harness = await start();
    harnesses.push(harness);
    const [tool] = harness.mcpTools as unknown as [{ input: { shape: Record<string, { description?: string }> } }];
    const { shape } = tool.input;
    const count = [RATES, AMOUNTS, FLAGS].reduce((sum, table) => sum + Object.keys(table).length, MONTHS.length + 2);
    expect(Object.keys(shape)).toHaveLength(count);
    for (const [name, { description }] of Object.entries(shape)) expect(description, name).toMatch(/ /);
  });
});
