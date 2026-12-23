import { describe, expect, it } from "vitest";
import { planFund, readRules } from "../src/rules.ts";
import { household, NOW, RULES, start } from "./helpers.ts";

const LIFE = { now: NOW, workEnds: "2030-12", end: "2060-12" };
const PARAMETERS = { earliestPension: false, salaryGrowth: 0, grossSalary: 3_000_000 };

async function read(rules: typeof RULES, parameters = PARAMETERS) {
  const harness = await start({}, { ...household(), ...rules });
  const result = await readRules(harness.api, parameters, LIFE);
  harness.close();
  return result;
}
const without = (id: string) => Object.fromEntries(Object.entries(RULES).filter(([key]) => key !== id));

describe("the country's rules", () => {
  it("become rates and monthly amounts", async () => {
    const { rules, missing } = await read(RULES);
    expect(missing).toEqual([]);
    expect(rules.gainsTax.get(2030)).toBe(0.25);
    expect(rules.gainsTax.size).toBe(31);
    // 12,000.00 a year, less a fifth, over twelve months.
    expect(rules.pension).toEqual([{ from: "2040-01", monthly: 80_000 }]);
    expect(rules.employerContribution).toBe(180_000);
    expect(rules.fund).toMatchObject({ returnsTax: 0.1 });
    expect([rules.fund?.payoutTax[19], rules.fund?.payoutTax[20]]).toEqual([0.12, 0.06]);
    expect(rules.assumptions).toEqual([{ label: "test:assumption", value: "42" }]);
  });

  it("ask for the earliest pension when the user wants it", async () => {
    const { rules } = await read(RULES, { ...PARAMETERS, earliestPension: true });
    expect(rules.pension.map(({ from }) => from)).toEqual(["2038-01", "2040-01"]);
  });

  it("are none without a country pack, and each is named", async () => {
    const { rules, missing } = await read({});
    expect(missing).toEqual(Object.keys(RULES));
    expect(rules).toMatchObject({ pension: [], employerContribution: 0, fund: null });
    expect(rules.gainsTax.get(2030)).toBe(0);
  });

  it("do without any one of them", async () => {
    const untaxed = await read(without("income-tax@1"));
    expect(untaxed.missing).toEqual(["income-tax@1"]);
    expect(untaxed.rules.pension[0]?.monthly).toBe(100_000);
    expect((await read(without("capital-gains-tax@1"))).rules.gainsTax.get(2030)).toBe(0);
    // The fund's windows count from the state pension: without its date the fund stays shut.
    const unpensioned = await read(without("state-pension-estimate@1"));
    expect(unpensioned.missing).toEqual(["state-pension-estimate@1"]);
    expect(unpensioned.rules).toMatchObject({ pension: [], fund: null });
    const unfunded = await read(without("pension-fund-rules@1"));
    expect(unfunded.missing).toEqual(["pension-fund-rules@1"]);
    expect(unfunded.rules).toMatchObject({ fund: null, employerContribution: 0 });
    expect(unfunded.rules.pension).toHaveLength(1);
  });

  it("say when the pack lacks the person's settings", async () => {
    const { rules, missing } = await read({ ...RULES, "state-pension-estimate@1": { estimate: () => null } });
    expect(missing).toEqual(["state-pension-settings"]);
    expect(rules).toMatchObject({ pension: [], fund: null });
  });
});

describe("the pension fund's plan", () => {
  const windows = [
    { kind: "redemption", from: "2031-12", months: null, share: 0.5 },
    { kind: "early-income", from: "2030-12", months: 109, share: 1 },
    { kind: "at-retirement", from: "2040-01", months: null, share: 1 },
  ] as const;
  const both = { earlyIncome: true, redemption: true };

  it("starts no window before the month after work ends (rule 26)", () => {
    expect(planFund(windows, both, LIFE).payout).toEqual({ from: "2031-01", to: "2039-12", share: 1 });
  });

  it("starts no window before the first month simulated (rule 26)", () => {
    const life = { ...LIFE, now: "2034-05" };
    expect(planFund(windows, both, life).payout?.from).toBe("2034-06");
    expect(planFund(windows, { earlyIncome: false, redemption: true }, life)).toEqual({
      payout: { from: "2040-01", to: "2060-12", share: 1 },
      redemptions: [{ month: "2034-06", share: 0.5 }],
    });
  });

  it("redeems nothing once the fund pays an income, or unless asked to", () => {
    expect(planFund(windows, both, LIFE).redemptions).toEqual([]);
    expect(planFund(windows, { earlyIncome: false, redemption: false }, LIFE).redemptions).toEqual([]);
  });

  it("leaves the fund to retirement when the early window has closed", () => {
    const late = { now: NOW, workEnds: "2041-03", end: "2060-12" };
    expect(planFund(windows, both, late).payout).toEqual({ from: "2041-04", to: "2060-12", share: 1 });
  });

  it("pays nothing without windows, or when they open after the end", () => {
    expect(planFund([], both, LIFE)).toEqual({ payout: null, redemptions: [] });
    expect(planFund(windows.slice(2), both, { ...LIFE, end: "2039-12" }).payout).toBeNull();
  });
});
