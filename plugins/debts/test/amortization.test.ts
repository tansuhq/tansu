import { addMonths } from "@tansuhq/contracts";
import { describe, expect, it } from "vitest";
import { amortize, instalment } from "../src/amortization.ts";

const firstMonth = "2030-02";

describe("a loan's schedule", () => {
  it("matches an example worked by hand", () => {
    // 1,000.00 at 12% a year, 1% a month, in three instalments:
    // 1000 · 0.01 / (1 − 1.01^−3) = 340.0221…
    expect(amortize({ principal: 100_000, rate: 0.12, instalments: 3, firstMonth })).toEqual([
      { month: "2030-01", balance: 100_000, payment: 0, interest: 0 },
      { month: "2030-02", balance: 66_998, payment: 34_002, interest: 1_000 },
      { month: "2030-03", balance: 33_666, payment: 34_002, interest: 670 },
      { month: "2030-04", balance: 0, payment: 34_003, interest: 337 },
    ]);
  });

  it("works without interest, the last instalment making up the rounding", () => {
    const paid = (principal: number, instalments: number) =>
      amortize({ principal, rate: 0, instalments, firstMonth })
        .slice(1)
        .map(({ payment, interest }) => [payment, interest]);
    expect(paid(1_000, 3)).toEqual([
      [333, 0],
      [333, 0],
      [334, 0],
    ]);
    // Rounded up, the instalments repay it all early: the rest have nothing to pay.
    expect(paid(3, 5)).toEqual([
      [1, 0],
      [1, 0],
      [1, 0],
    ]);
  });

  it("adds up in every month and ends at zero, over a grid of terms", () => {
    for (const principal of [1, 99, 100_000, 25_000_001, 900_000_000_000])
      for (const rate of [0, 1e-9, 0.001, 0.0325, 0.2, 1])
        for (const instalments of [1, 2, 7, 120, 360, 600]) {
          const terms = JSON.stringify({ principal, rate, instalments });
          const months = amortize({ principal, rate, instalments, firstMonth });
          const [first, ...paid] = months;
          expect(first, terms).toEqual({ month: "2030-01", balance: principal, payment: 0, interest: 0 });
          expect(paid.length, terms).toBeLessThanOrEqual(instalments);
          const wrong = paid.filter(({ month, balance, payment, interest }, i) => {
            const before = months[i]?.balance as number;
            const whole = [balance, payment, interest].every((amount) => Number.isSafeInteger(amount) && amount >= 0);
            return !whole || payment !== interest + (before - balance) || month !== addMonths(firstMonth, i);
          });
          expect(wrong, terms).toEqual([]);
          expect(months.at(-1)?.balance, terms).toBe(0);
        }
  });

  it("pays the same amount every month but the last, which differs by less than the rounding can add up to", () => {
    const terms = { principal: 18_000_000, rate: 0.0325, instalments: 300 };
    const paid = amortize({ ...terms, firstMonth }).slice(1);
    const amount = instalment(terms.principal, terms.rate, terms.instalments);
    expect(paid).toHaveLength(300);
    expect(new Set(paid.slice(0, -1).map(({ payment }) => payment))).toEqual(new Set([amount]));
    // Half a unit on each instalment and on each interest, with interest on it.
    expect(Math.abs((paid.at(-1)?.payment as number) - amount)).toBeLessThan(terms.instalments * 2);
  });
});
