import type { InvestmentKind } from "@tansuhq/contracts";
import { describe, expect, it } from "vitest";
import { inOrder, NOTHING, shortfall, take, trade } from "../src/position.ts";

type Line = [date: string, kind: InvestmentKind, quantity: number];
const trades = (...lines: Line[]) =>
  lines.map(([date, kind, quantity], index) => ({ id: index + 1, date, kind, quantity }));

describe("the units an instrument's trades leave", () => {
  it("count by day, a purchase before the day's sales, then as entered", () => {
    const rows = trades(
      ["2030-02-01", "sell", 1],
      ["2030-02-01", "sell", 2],
      ["2030-02-01", "buy", 3],
      ["2030-01-01", "buy", 4],
    );
    expect(inOrder(rows).map(({ id }) => id)).toEqual([4, 3, 1, 2]);
  });

  it("are none, not a crumb, when fractions add up to what is sold", () => {
    expect(0.1 + 0.2 - 0.3).not.toBe(0);
    expect(take(0.1 + 0.2, 0.3)).toEqual({ left: 0, short: 0 });
    expect(take(0.3, 0.1 + 0.2)).toEqual({ left: 0, short: 0 });
    expect(take(1e12 + 0.5, 1e12)).toEqual({ left: 0, short: 0 });
    expect(take(5, 2)).toEqual({ left: 3, short: 0 });
    expect(take(2, 5)).toEqual({ left: 0, short: 3 });
  });

  it("fall short by what each sale lacked on its day, whatever is bought later", () => {
    expect(shortfall([])).toBe(0);
    expect(shortfall(trades(["2030-01-01", "buy", 5], ["2030-01-02", "sell", 5]))).toBe(0);
    expect(
      shortfall(
        trades(
          ["2030-01-01", "buy", 5],
          ["2030-01-02", "sell", 7],
          ["2030-01-03", "dividend", 0],
          ["2030-01-04", "buy", 10],
          ["2030-01-05", "sell", 11],
        ),
      ),
    ).toBe(3);
  });
});

describe("the cost of a position", () => {
  const buy = { kind: "buy", quantity: 10, amount: 100_000, fees: 500 } as const;
  const sell = { ...buy, kind: "sell" } as const;

  it("is what was paid, fees included, and leaves at the average with each sale", () => {
    const once = trade(NOTHING, buy);
    expect(once).toEqual({ units: 10, cost: 100_500, realised: 0, short: 0 });
    const twice = trade(once, { ...buy, amount: 200_000, fees: 0 });
    expect(twice).toEqual({ units: 20, cost: 300_500, realised: 0, short: 0 });
    // A quarter of the units takes a quarter of the cost, whatever the sale brought.
    expect(trade(twice, { ...sell, quantity: 5, amount: 1 })).toEqual({
      ...{ units: 15, cost: 225_375, short: 0 },
      realised: 1 - 500 - 75_125,
    });
    expect(trade(twice, { ...sell, quantity: 3 })).toMatchObject({ cost: 255_425 });
  });

  it("is nothing once all is sold, and counts what was sold without being held", () => {
    const thirds = [0.1, 0.2].reduce((held, quantity) => trade(held, { ...buy, quantity }), NOTHING);
    expect(trade(thirds, { ...sell, quantity: 0.3 })).toMatchObject({
      units: 0,
      cost: 0,
      realised: 100_000 - 500 - 201_000,
    });
    expect(trade(trade(NOTHING, buy), { ...sell, quantity: 12 })).toMatchObject({ units: 0, cost: 0, short: 2 });
  });
});
