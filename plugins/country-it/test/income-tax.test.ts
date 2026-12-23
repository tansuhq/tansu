import type { IncomeTax, SingleClient } from "@tansuhq/contracts";
import { incomeTaxConformance } from "@tansuhq/contracts/conformance";
import { describe, expect, it } from "vitest";
import { deduction, progressive } from "../src/income-tax.ts";
import { readSurtax } from "../src/surtax.ts";
import { conforms, SURTAXES, start } from "./helpers.ts";

const client = async (...args: Parameters<typeof start>) =>
  (await start(...args)).provided("income-tax@1") as SingleClient<IncomeTax>;

describe("income-tax@1 conformance", () => conforms(incomeTaxConformance, SURTAXES));

describe("the national tax", () => {
  it("taxes each slice at its own rate, the open top band included (rule 27)", async () => {
    const tax = await client();
    const bands = await tax.bands({ year: 2026, kind: "pension" });
    expect(bands).toEqual([
      { upTo: 2_800_000, rate: 0.23 },
      { upTo: 5_000_000, rate: 0.33 },
      { upTo: null, rate: 0.43 },
    ]);
    // 28,000 at 23%, 22,000 at 33%, 10,000 at 43%.
    expect(progressive(6_000_000, bands)).toBeCloseTo(1_800_000);
    expect(progressive(6_000_000, JSON.parse(JSON.stringify(bands)))).toBeCloseTo(1_800_000);
    expect(progressive(0, bands)).toBe(0);
  });

  it("knows the 2025 scale, and says when it borrows a year's rules", async () => {
    const tax = await client();
    const labels = async (year: number) =>
      (await tax.annual({ year, kind: "pension", gross: 4_000_000 })).breakdown.map(({ label }) => label);
    expect((await tax.bands({ year: 2025, kind: "pension" }))[1]?.rate).toBe(0.35);
    expect((await tax.bands({ year: 2019, kind: "pension" }))[1]?.rate).toBe(0.35);
    expect((await tax.bands({ year: 2060, kind: "pension" }))[1]?.rate).toBe(0.33);
    expect(await labels(2019)).toContain("country-it:tax.earliestRules");
    expect(await labels(2060)).toContain("country-it:tax.latestRules");
    expect((await labels(2026)).filter((label) => label.endsWith("Rules"))).toEqual([]);
  });
});

describe("the deductions", () => {
  it.each([
    ["pension", 8_500, 1_955],
    ["pension", 26_000, 700 + (1_255 * 2_000) / 19_500 + 50],
    ["pension", 28_000, 750],
    ["pension", 39_000, 350],
    ["pension", 50_000, 0],
    ["pension", 90_000, 0],
    ["employment", 15_000, 1_955],
    ["employment", 20_000, 1_910 + (1_190 * 8_000) / 13_000],
    ["employment", 28_000, 1_910 + 65 + 1_000],
    ["employment", 36_000, (1_910 * 14_000) / 22_000 + 500],
    ["employment", 45_000, (1_910 * 5_000) / 22_000],
    ["self-employment", 5_500, 1_265],
    ["self-employment", 12_000, 500 + (765 * 16_000) / 22_500 + 50],
    ["self-employment", 28_000, 500],
  ] as const)("on %s income of %d", (kind, income, expected) => {
    expect(deduction(income, kind)).toBeCloseTo(expected, 6);
  });
});

describe("a pension's net", () => {
  it("takes the tax, less the deduction, and both surtaxes", async () => {
    const { tax, net, breakdown } = await (await client(SURTAXES)).annual({
      year: 2026,
      kind: "pension",
      gross: 2_600_000,
    });
    expect(breakdown).toEqual([
      { label: "country-it:tax.national", amount: 598_000 },
      { label: "country-it:tax.deduction", amount: -87_872 },
      { label: "country-it:tax.regional", amount: 50_000 },
      { label: "country-it:tax.municipal", amount: 20_800 },
    ]);
    expect(tax).toBe(580_928);
    expect(net).toBe(2_019_072);
  });

  it("owes no surtax when it owes no national tax", async () => {
    expect((await (await client(SURTAXES)).annual({ year: 2026, kind: "pension", gross: 800_000 })).tax).toBe(0);
  });

  it("says which surtax it could not count, and that the rules are in euro", async () => {
    const zero = async (config: object, currency = "EUR") =>
      (
        await (
          await client(config as Record<string, unknown>, { instance: { baseCurrency: currency } })
        ).annual({
          year: 2026,
          kind: "pension",
          gross: 2_600_000,
        })
      ).breakdown
        .filter(({ amount }) => amount === 0)
        .map(({ label }) => label);
    expect(await zero({})).toEqual(["country-it:tax.regionalUnset", "country-it:tax.municipalUnset"]);
    expect(await zero({ regionalSurtax: ["15000: 1.5"], municipalSurtax: ["0.8"] })).toEqual([
      "country-it:tax.regionalInvalid",
    ]);
    expect(await zero(SURTAXES, "CHF")).toEqual(["country-it:tax.notEuro"]);
  });
});

describe("a surtax's bands", () => {
  it("reads bands, a single rate, commas and a percent sign", () => {
    expect(readSurtax(["15000: 1,5", " 28000,50 : 2 % ", "3"])).toEqual([
      { upTo: 1_500_000, rate: 0.015 },
      { upTo: 2_800_050, rate: 0.02 },
      { upTo: null, rate: 0.03 },
    ]);
    expect(readSurtax(["0.8"])).toEqual([{ upTo: null, rate: 0.008 }]);
    expect(readSurtax([])).toBeNull();
    expect(readSurtax(undefined)).toBeNull();
  });

  it.each([
    ["a closed last band", ["15000: 1.5"]],
    ["an open band before the last", ["1.5", "2"]],
    ["bands out of order", ["28000: 1.5", "15000: 2", "3"]],
    ["a band up to nothing", ["0: 1.5", "2"]],
    ["words", ["all of it", "2"]],
  ])("refuses %s", (_name, lines) => {
    expect(readSurtax(lines)).toBe("invalid");
  });
});

it("tells consumers when the settings change", async () => {
  const harness = await start();
  await harness.dispatch("config.changed", {} as never);
  expect(harness.emitted.map(({ contractId }) => contractId)).toContain("income-tax@1");
  harness.close();
});
