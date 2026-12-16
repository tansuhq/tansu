import { describe, expect, it } from "vitest";
import { FORMATS, formatValue } from "../src/format.ts";

// The spec's examples (docs/ui/declarative-spec.md, Formats): number locale
// it-IT, base currency EUR with two decimals. Intl separates the currency
// with a no-break space; the spec's table shows a plain one.
const it_IT = { numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "it" };
const plain = (text: string) => text.replaceAll(" ", " ").replaceAll(" ", " ");

describe("formatValue", () => {
  it.each([
    ["money", 1234567, "12.345,67 €"],
    ["money-compact", 1234567, "12K €"],
    ["percent", 0.126, "12,6%"],
    ["number", 12345.5, "12.345,5"],
    ["month", "2026-03", "mar 2026"],
    ["date", "2026-03-12", "12/03/2026"],
  ] as const)("formats %s as the spec shows", (format, value, shown) => {
    expect(plain(formatValue(format, value, it_IT))).toBe(shown);
  });

  it("uses the number locale for numbers and the UI language for month names", () => {
    const english = { ...it_IT, language: "en" };
    expect(plain(formatValue("money", 1234567, english))).toBe("12.345,67 €");
    expect(formatValue("month", "2026-03", english)).toBe("Mar 2026");
    expect(plain(formatValue("money", 1234567, { ...english, numberLocale: "en-US" }))).toBe("€12,345.67");
  });

  it("reads money in the currency's minor units", () => {
    // it-IT groups from five digits on.
    expect(plain(formatValue("money", 1234, { ...it_IT, currency: "JPY", currencyExponent: 0 }))).toBe("1234 JPY");
    expect(plain(formatValue("money", -500, it_IT))).toBe("-5,00 €");
  });

  it("honours decimals for numbers and percents", () => {
    expect(formatValue("number", 2.5, { ...it_IT, decimals: 2 })).toBe("2,50");
    expect(formatValue("number", 2.567, { ...it_IT, decimals: 0 })).toBe("3");
    expect(plain(formatValue("percent", 0.12345, { ...it_IT, decimals: 2 }))).toBe("12,35%");
  });

  it("shows a dash for a missing value and refuses what a format cannot read", () => {
    expect(formatValue("money", null, it_IT)).toBe("—");
    expect(formatValue("month", undefined, it_IT)).toBe("—");
    expect(() => formatValue("money", 12.5, it_IT)).toThrow(/minor units/);
    expect(() => formatValue("month", "2026-13", it_IT)).toThrow(/YYYY-MM/);
    expect(() => formatValue("date", "2026-02-30", it_IT)).toThrow(/YYYY-MM-DD/);
    expect(() => formatValue("number", "12", it_IT)).toThrow(/a number/);
    expect(() => formatValue("number", 1, { ...it_IT, decimals: 7 })).toThrow(/decimals/);
  });

  it("lists every format of the spec", () => {
    expect(FORMATS).toEqual(["money", "money-compact", "percent", "number", "month", "date"]);
  });
});
