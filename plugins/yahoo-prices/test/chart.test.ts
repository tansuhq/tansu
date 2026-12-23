import { describe, expect, it } from "vitest";
import { fetchChart, readChart } from "../src/chart.ts";
import { yahooSymbol } from "../src/symbol.ts";
import { chartOf, fakeYahoo, json, type Quote } from "./helpers.ts";

const euro = (more: Partial<Quote>): Quote => ({ currency: "EUR", closes: [], ...more });
const read = (quote: Quote) => readChart(chartOf(quote));

describe("readChart", () => {
  it("keeps the last close of a day, and skips a day without one", () => {
    const chart = read(
      euro({
        closes: [
          ["2030-07-10", 10],
          ["2030-07-11", null],
          ["2030-07-12", 11],
          ["2030-07-12", 12],
          ["2030-07-12", null],
        ],
      }),
    );
    expect(chart).toEqual({
      currency: "EUR",
      closes: [
        { date: "2030-07-10", close: 10 },
        { date: "2030-07-12", close: 12 },
      ],
    });
  });

  it("fills the latest session's missing close from the metadata", () => {
    const closes: Quote["closes"] = [
      ["2030-07-11", 10],
      ["2030-07-12", null],
    ];
    const latest: Quote["latest"] = ["2030-07-12T15:35:00Z", 10.5];
    expect(read(euro({ closes, latest }))?.closes.at(-1)).toEqual({ date: "2030-07-12", close: 10.5 });
    // A bar that has its close wins.
    expect(read(euro({ closes: [["2030-07-12", 11]], latest }))?.closes).toEqual([{ date: "2030-07-12", close: 11 }]);
  });

  it("dates a bar by the exchange's own day", () => {
    const sydney = euro({ currency: "AUD", gmtoffset: 36_000, opens: "23:00:00Z", closes: [["2030-07-11", 7]] });
    expect(read(sydney)?.closes).toEqual([{ date: "2030-07-12", close: 7 }]);
  });

  it.each([
    ["GBp", "GBP"],
    ["ILA", "ILS"],
    ["ZAc", "ZAR"],
  ])("turns a price in hundredths (%s) into %s", (currency, whole) => {
    const chart = read({
      currency,
      closes: [["2030-07-11", 1234.5]],
      latest: ["2030-07-12T15:35:00Z", 1230],
    });
    expect(chart).toEqual({
      currency: whole,
      closes: [
        { date: "2030-07-11", close: 12.345 },
        { date: "2030-07-12", close: 12.3 },
      ],
    });
  });

  it("drops the digits a 32-bit float made up, and no others", () => {
    const closes: Quote["closes"] = [
      ["2030-07-11", Math.fround(123.46)],
      ["2030-07-12", 1234.56789],
    ];
    expect(read(euro({ closes }))?.closes.map(({ close }) => close)).toEqual([123.46, 1234.56789]);
  });

  it("refuses zero and negative prices, which are errors of the source", () => {
    const closes: Quote["closes"] = [
      ["2030-07-11", 0],
      ["2030-07-12", -3],
    ];
    expect(read(euro({ closes }))?.closes).toEqual([]);
  });

  it("knows no symbol without a result, and refuses what it cannot read", () => {
    expect(readChart({ chart: { result: null } })).toBeNull();
    expect(readChart({ chart: { result: [] } })).toBeNull();
    for (const bad of [null, {}, { chart: { result: [{ meta: {} }] } }, "<html>"])
      expect(() => readChart(bad)).toThrow(/unknown shape/);
    expect(() => read(euro({ currency: "???" }))).toThrow(/currency/);
  });
});

describe("fetchChart", () => {
  const now = new Date("2030-07-15T20:00:00Z");

  it("asks for a period in days, and never for a range", async () => {
    const yahoo = fakeYahoo({ "TNSW.MI": euro({ closes: [["2030-07-12", 5]] }) });
    await fetchChart(yahoo.fetch, "TNSW.MI", { from: null, now });
    await fetchChart(yahoo.fetch, "TNSW.MI", { from: "2030-07-05", now });
    const queries = yahoo.asked.map(({ url }) => Object.fromEntries(url.searchParams));
    const period2 = String(Date.parse("2030-07-15T20:00:00Z") / 1000);
    expect(queries).toEqual([
      { interval: "1d", period1: "0", period2 },
      { interval: "1d", period1: String(Date.parse("2030-07-05") / 1000), period2 },
    ]);
    expect(yahoo.asked[0]?.url.pathname).toBe("/v8/finance/chart/TNSW.MI");
  });

  it("answers null for an unknown symbol, and throws for any other refusal", async () => {
    const yahoo = fakeYahoo({});
    expect(await fetchChart(yahoo.fetch, "TNSX", { from: null, now })).toBeNull();
    for (const [status, tooMany] of [
      [429, true],
      [503, false],
    ] as const) {
      yahoo.instead = () => json({}, status);
      await expect(fetchChart(yahoo.fetch, "TNSX", { from: null, now })).rejects.toMatchObject({
        message: `status ${status}`,
        tooMany,
      });
    }
  });
});

describe("yahooSymbol", () => {
  it.each([
    [{ symbol: "TNSW" }, "TNSW"],
    [{ symbol: "TNSW.MI" }, "TNSW.MI"],
    [{ symbol: "TNSW", exchange: "XMIL" }, "TNSW.MI"],
    [{ symbol: "TNSW", exchange: "XETR" }, "TNSW.DE"],
    [{ symbol: "TNSW", exchange: "XNAS" }, "TNSW"],
    [{ symbol: "TNS.B", exchange: "XNYS" }, "TNS-B"],
    [{ symbol: "TNS B", exchange: "XCSE" }, "TNS-B.CO"],
    [{ symbol: "7", exchange: "XHKG" }, "0007.HK"],
    [{ symbol: "TNSW", exchange: "XXXX" }, null],
    [{ symbol: "TNSW", exchange: "constructor" }, null],
    [{ symbol: "../TNSW" }, null],
    [{ symbol: "TNSW?range=max" }, null],
  ])("calls %j %s", (instrument, expected) => {
    expect(yahooSymbol(instrument)).toBe(expected);
  });
});
