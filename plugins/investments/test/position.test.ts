import type { InvestmentKind } from "@tansuhq/contracts";
import { describe, expect, it } from "vitest";
import { inOrder, shortfall, take } from "../src/position.ts";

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
