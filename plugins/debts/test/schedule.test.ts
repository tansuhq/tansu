import { addMonths } from "@tansuhq/contracts";
import { describe, expect, it } from "vitest";
import { instalment, type Recorded, scheduleOf } from "../src/schedule.ts";
import type { Terms } from "../src/terms.ts";

const firstMonth = "2030-02";
/** The terms alone, as nothing on record leaves them. */
const amortize = (terms: Terms) =>
  scheduleOf(terms, new Map(), "2030-01").map(({ projected: _projected, ...month }) => month);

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

describe("a debt with months on record", () => {
  const terms = { principal: 100_000, rate: 0.12, instalments: 3, firstMonth };
  const on = (months: Record<string, Partial<Recorded> & { balance: number }>) =>
    new Map(Object.entries(months).map(([month, row]) => [month, { payment: null, interest: null, ...row }]));
  const lines = (...args: Parameters<typeof scheduleOf>) =>
    scheduleOf(...args).map(
      ({ month, balance, payment, interest, projected }) =>
        `${month} ${balance} ${payment} ${interest}${projected ? " projected" : ""}`,
    );

  it("is nothing without terms or a month on record", () => {
    expect(lines(null, on({}), "2030-01")).toEqual([]);
  });

  it("lowers the instalments after an early repayment, to end in the same month", () => {
    // 20,000 left, two instalments: 20000 · 0.01 / (1 − 1.01^−2) = 10150.2…
    expect(lines(terms, on({ "2030-02": { balance: 20_000 } }), "2030-02")).toEqual([
      "2030-01 100000 0 0",
      "2030-02 20000 81000 1000",
      "2030-03 10050 10150 200 projected",
      "2030-04 0 10151 101 projected",
    ]);
  });

  it("ends when the record says it is paid off, and goes on when the last instalment left something", () => {
    expect(lines(terms, on({ "2030-02": { balance: 0 } }), "2030-06")).toEqual([
      "2030-01 100000 0 0",
      "2030-02 0 101000 1000",
    ]);
    const late = lines(terms, on({ "2030-04": { balance: 500 } }), "2030-05");
    expect(late.slice(2)).toEqual(["2030-03 33666 34002 670", "2030-04 500 33503 337", "2030-05 500 0 0"]);
    expect(lines(terms, on({ "2030-04": { balance: 500 } }), "2030-03")).toHaveLength(4);
  });

  it("starts from a record before the loan, and takes one in the month of the loan as its principal", () => {
    expect(lines(terms, on({ "2029-11": { balance: 0 }, "2030-01": { balance: 300 } }), "2029-01")).toEqual([
      "2029-11 0 0 0 projected",
      "2029-12 0 0 0 projected",
      "2030-01 300 0 0 projected",
      "2030-02 201 102 3 projected",
      "2030-03 101 102 2 projected",
      "2030-04 0 102 1 projected",
    ]);
  });

  it("without terms repeats the last balance up to the current month", () => {
    const card = on({ "2030-01": { balance: 90 }, "2030-03": { balance: 40 } });
    const known = ["2030-01 90 0 0", "2030-02 90 0 0", "2030-03 40 50 0"];
    expect(lines(null, card, "2030-04")).toEqual([...known, "2030-04 40 0 0"]);
    expect(lines(null, card, "2030-03")).toEqual(known);
    expect(lines(null, on({ "2030-01": { balance: 90 }, "2030-02": { balance: 0 } }), "2030-09")).toHaveLength(2);
  });

  it("reaches the last month there is", () => {
    expect(lines(null, on({ "9999-12": { balance: 9 } }), "2030-01")).toEqual(["9999-12 9 0 0 projected"]);
  });

  it("works out the payment or the interest that nobody said", () => {
    const of = (row: Partial<Recorded> & { balance: number }, rate = 0.12) =>
      lines({ ...terms, rate }, on({ "2030-02": row }), "2030-02")[1];
    expect(of({ balance: 60_000, payment: 41_500 })).toBe("2030-02 60000 41500 1500");
    expect(of({ balance: 60_000, interest: 900 })).toBe("2030-02 60000 40900 900");
    expect(of({ balance: 60_000, payment: 7, interest: 5 })).toBe("2030-02 60000 7 5");
    // Less paid than the balance fell by: none of it was interest.
    expect(of({ balance: 60_000, payment: 30_000 })).toBe("2030-02 60000 30000 0");
    expect(of({ balance: 100_400 })).toBe("2030-02 100400 600 600");
    expect(of({ balance: 105_000 })).toBe("2030-02 105000 0 0");
  });
});
