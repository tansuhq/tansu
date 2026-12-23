import type { InvestmentKind } from "@tansuhq/contracts";
import { describe, expect, it } from "vitest";
import { type PriceSource, type Quote, timeline, worth } from "../src/timeline.ts";

type Line = [date: string, kind: InvestmentKind, quantity: number, amount: number, fees?: number];
const lines = (...all: Line[]) =>
  all.map(([date, kind, quantity, amount, fees = 0], index) => ({ id: index + 1, date, kind, quantity, amount, fees }));
const quote = (date: string, price: number, source: PriceSource = "provider"): Quote => ({ date, price, source });
const days = (transactions: Line[], ...quotes: Quote[]) =>
  timeline(lines(...transactions), quotes, 100).map(
    ({ date, units, value, quote }) => `${date} ${units} ${value} ${quote?.source ?? "none"}`,
  );
const buy: Line = ["2030-01-10", "buy", 10, 100_000];

describe("a holding, day by day", () => {
  it("is worth its last price, from the first trade on", () => {
    expect(days([buy], quote("2030-01-09", 90), quote("2030-01-11", 101), quote("2030-02-01", 99.995))).toEqual([
      "2030-01-10 10 100000 trade",
      "2030-01-11 10 101000 provider",
      "2030-02-01 10 99995 provider",
    ]);
  });

  it("takes the price typed by hand first, then a price plugin's, then the day's trade", () => {
    const [hand, provider] = [quote("2030-01-10", 130, "hand"), quote("2030-01-10", 120)];
    expect(days([buy], provider)).toEqual(["2030-01-10 10 120000 provider"]);
    for (const order of [
      [hand, provider],
      [provider, hand],
    ])
      expect(days([buy], ...order)).toEqual(["2030-01-10 10 130000 hand"]);
    // A newer price counts whoever it comes from.
    expect(days([buy, ["2030-01-12", "sell", 1, 11_000]], hand).at(-1)).toBe("2030-01-12 9 99000 trade");
  });

  it("ends with the sale of all of it, and starts again with a new purchase", () => {
    const sold: Line = ["2030-02-01", "sell", 10, 90_000];
    const again: Line = ["2030-04-01", "buy", 1, 0];
    expect(days([buy, sold, again], quote("2030-03-01", 95))).toEqual([
      "2030-01-10 10 100000 trade",
      "2030-02-01 0 0 trade",
      "2030-04-01 1 9500 provider",
    ]);
  });

  it("keeps its value when units come for nothing, unless a price plugin says otherwise", () => {
    const split: Line = ["2030-02-01", "buy", 10, 0];
    expect(days([buy, split])).toEqual(["2030-01-10 10 100000 trade", "2030-02-01 20 100000 trade"]);
    expect(days([buy, split], quote("2030-01-31", 51)).at(-1)).toBe("2030-02-01 20 102000 provider");
    expect(days([buy, split], quote("2030-02-01", 52)).at(-1)).toBe("2030-02-01 20 104000 provider");
  });

  it("says how much one unit grew between two prices, splits aside", () => {
    const growth = (transactions: Line[], ...quotes: Quote[]) =>
      timeline(lines(...transactions), quotes, 100).map((day) => day.growth);
    const split: Line = ["2030-02-01", "buy", 10, 0];
    const sold: Line = ["2030-02-01", "sell", 5, 25_000];
    expect(growth([buy], quote("2030-01-11", 110), quote("2030-01-12", 99))).toEqual([1, 1.1, 0.9]);
    // Typed prices are what a unit was worth then: 100, and 50 for one of twice as many.
    expect(growth([buy, split])).toEqual([1, 1]);
    expect(growth([buy, split, sold])).toEqual([1, 1]);
    expect(growth([buy, split], quote("2030-02-01", 60))).toEqual([1, 1.2]);
    // A price plugin's old closes already are of the new units.
    expect(growth([buy, split], quote("2030-01-10", 50), quote("2030-02-01", 60))).toEqual([1, 1.2]);
  });

  it("is worth nothing while no price is known, and pays no heed to dividends and fees", () => {
    expect(days([["2030-01-10", "buy", 3, 0]])).toEqual(["2030-01-10 3 0 none"]);
    expect(days([buy, ["2030-01-20", "dividend", 0, 500], ["2030-01-21", "fee", 0, 100]])).toHaveLength(1);
    expect(days([], quote("2030-01-10", 5))).toEqual([]);
  });

  it("rounds once, and stays within what a number holds", () => {
    expect(worth(3, 33.335, 100)).toBe(10_001);
    expect(worth(7, 1_234, 1)).toBe(8_638);
    expect(worth(1e12, 1e12, 100)).toBe(Number.MAX_SAFE_INTEGER);
  });
});
