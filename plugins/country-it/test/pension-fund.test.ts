import type { PensionFundRules, SingleClient } from "@tansuhq/contracts";
import { pensionFundRulesConformance } from "@tansuhq/contracts/conformance";
import { describe, expect, it } from "vitest";
import { payoutWindows } from "../src/pension-fund.ts";
import { conforms, start } from "./helpers.ts";

describe("pension-fund-rules@1 conformance", () => conforms(pensionFundRulesConformance, {}));

const show = (workEnds: string, unemployed = true) =>
  payoutWindows(workEnds, "2060-04", unemployed).map(({ kind, from, months }) => `${kind} ${from} ${months}`);

describe("payout windows", () => {
  it("opens early income ten years ahead for who has been out of work for two", () => {
    expect(show("2040-12")).toEqual([
      "redemption 2041-12 null",
      "redemption 2044-12 null",
      "early-income 2050-04 120",
      "at-retirement 2060-04 null",
    ]);
    expect(show("2040-12", false)).toEqual(["early-income 2055-04 60", "at-retirement 2060-04 null"]);
  });

  it("opens it at once within five years of the pension, and after a wait just before", () => {
    expect(show("2057-06")[0]).toBe("early-income 2057-06 34");
    expect(show("2054-04")).toContain("early-income 2055-04 60");
    expect(show("2052-06")).toContain("early-income 2054-06 70");
  });

  it("leaves only the ordinary payout to who works past the pension", () => {
    expect(show("2060-04")).toEqual(["at-retirement 2060-04 null"]);
    expect(show("2063-06")).toEqual(["at-retirement 2063-06 null"]);
  });

  it("gives half at the first redemption and the rest at the second", () => {
    expect(payoutWindows("2040-12", "2060-04", true).map(({ share }) => share)).toEqual([0.5, 1, 1, 1]);
  });
});

it("taxes returns and payouts, and routes severance pay into the fund", async () => {
  const harness = await start();
  const fund = harness.provided("pension-fund-rules@1") as SingleClient<PensionFundRules>;
  expect(await fund.returnsTax()).toBe(0.2);
  expect(await fund.employerContribution({ annualGrossSalary: 3_000_000 })).toBe(207_300);
  const rates = await Promise.all([0, 15, 15.9, 20, 35, 50].map((y) => fund.payoutTax({ yearsOfMembership: y })));
  expect(rates.map((rate) => rate.toFixed(4))).toEqual(["0.1500", "0.1500", "0.1500", "0.1350", "0.0900", "0.0900"]);
  harness.close();
});
