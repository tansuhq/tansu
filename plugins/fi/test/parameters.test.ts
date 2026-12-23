import { describe, expect, it } from "vitest";
import { readParameters } from "../src/parameters.ts";
import { DATES, NOW } from "./helpers.ts";

const read = (config: Record<string, unknown> = {}, query: Record<string, string> = {}) =>
  readParameters({ ...DATES, ...config }, query, NOW);

describe("the parameters", () => {
  it("have a usual value for everything but the dates", () => {
    const { parameters, problems } = read();
    expect(problems).toEqual([]);
    expect(parameters).toMatchObject({
      ...DATES,
      withdrawalRate: 0.04,
      monthlySavings: null,
      fundContribution: 0,
      earlyIncome: true,
      redemption: false,
      fundSince: null,
    });
  });

  it("take the sliders over the settings, in the settings' own types", () => {
    const query = { withdrawalRate: "0.03", workEnds: "2035-06", monthlySavings: "-5000", redemption: "true" };
    const { parameters, problems } = read({ withdrawalRate: 0.05, expenseGrowth: 0.01 }, query);
    expect(problems).toEqual([]);
    expect(parameters).toMatchObject({
      withdrawalRate: 0.03,
      expenseGrowth: 0.01,
      workEnds: "2035-06",
      monthlySavings: -5000,
      redemption: true,
    });
  });

  it("name each date that is missing", () => {
    expect(readParameters({}, {}, NOW).problems).toEqual([
      { input: "workEnds", reason: "missing" },
      { input: "simulationEnds", reason: "missing" },
    ]);
  });

  it.each([
    [{ withdrawalRate: "0" }, "withdrawalRate", "invalid"],
    [{ withdrawalRate: "" }, "withdrawalRate", "invalid"],
    [{ investmentReturn: "3" }, "investmentReturn", "invalid"],
    [{ inflation: "NaN" }, "inflation", "invalid"],
    [{ monthlySavings: "1.5" }, "monthlySavings", "invalid"],
    [{ incomeAfterWork: "-1" }, "incomeAfterWork", "invalid"],
    [{ workEnds: "2030-13" }, "workEnds", "invalid"],
    [{ fundSince: "yesterday" }, "fundSince", "invalid"],
    [{ simulationEnds: NOW }, "simulationEnds", "past"],
    [{ simulationEnds: "2130-02" }, "simulationEnds", "far"],
  ] as const)("name an input that cannot be used: %o", (query, input, reason) => {
    expect(read({}, query as unknown as Record<string, string>).problems).toEqual([{ input, reason }]);
  });

  it("never redeem the pension fund by mistake (rule 26)", () => {
    expect(read({}, { redemption: "maybe" })).toMatchObject({ parameters: { redemption: false }, problems: [] });
  });
});
