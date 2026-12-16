import { describe, expect, it } from "vitest";
import { checkSetup, currencyExponent, numberLocale, timeZone } from "../src/setup.ts";

const valid = {
  username: "admin",
  password: "fifteen characters",
  baseCurrency: "EUR",
  language: "it",
  numberLocale: "it-IT",
  timeZone: "Europe/Rome",
};

describe("the instance settings' checks", () => {
  it("take a currency's exponent from Intl, and refuse what is not ISO 4217", () => {
    expect(currencyExponent("EUR")).toBe(2);
    expect(currencyExponent("JPY")).toBe(0);
    expect(currencyExponent("BHD")).toBe(3);
    for (const code of ["eur", "EURO", "XYZ", ""]) expect(currencyExponent(code), code).toBeNull();
  });

  it("canonicalise a number locale and an IANA time zone, and refuse unknown ones", () => {
    expect(numberLocale("de-ch")).toBe("de-CH");
    expect(numberLocale("en-US")).toBe("en-US");
    expect(numberLocale("not a locale")).toBeNull();
    expect(timeZone("Europe/Rome")).toBe("Europe/Rome");
    expect(timeZone("UTC")).toBe("UTC");
    expect(timeZone("Mars/Olympus_Mons")).toBeNull();
    expect(timeZone("")).toBeNull();
  });
});

describe("checkSetup", () => {
  it("accepts a complete request and derives the currency exponent", () => {
    expect(checkSetup({ ...valid, username: " admin ", numberLocale: "it-it" })).toEqual({
      ok: true,
      username: "admin",
      password: "fifteen characters",
      instance: {
        baseCurrency: "EUR",
        currencyExponent: 2,
        numberLocale: "it-IT",
        timeZone: "Europe/Rome",
        language: "it",
      },
    });
  });

  it("names every field that is wrong, with a code the shell translates", () => {
    expect(
      checkSetup({
        username: "",
        password: "short",
        baseCurrency: "XYZ",
        language: "fr",
        numberLocale: "!!",
        timeZone: "Nowhere/Town",
      }),
    ).toEqual({
      ok: false,
      fields: {
        username: "username",
        password: "password",
        baseCurrency: "currency",
        language: "language",
        numberLocale: "locale",
        timeZone: "timeZone",
      },
    });
  });

  it("marks missing or non-string fields as required", () => {
    expect(checkSetup({ ...valid, timeZone: 3, language: undefined })).toEqual({
      ok: false,
      fields: { timeZone: "required", language: "required" },
    });
    expect(checkSetup(null)).toEqual({ ok: false, fields: {} });
  });
});
