import { describe, expect, it } from "vitest";
import { MoneySchema, roundMinor } from "../src/money.ts";

const MAX = Number.MAX_SAFE_INTEGER; // 2^53 - 1

describe("MoneySchema", () => {
  it("accepts safe integers of either sign, up to 2^53 - 1", () => {
    expect(MoneySchema.parse(0)).toBe(0);
    expect(MoneySchema.parse(1999)).toBe(1999);
    expect(MoneySchema.parse(-1999)).toBe(-1999);
    expect(MoneySchema.parse(MAX)).toBe(MAX);
    expect(MoneySchema.parse(-MAX)).toBe(-MAX);
  });

  it("rejects 2^53 and beyond, where integers stop being exact", () => {
    expect(MoneySchema.safeParse(2 ** 53).success).toBe(false);
    expect(MoneySchema.safeParse(-(2 ** 53)).success).toBe(false);
    expect(MoneySchema.safeParse(1e300).success).toBe(false);
  });

  it("rejects non-integers, NaN, infinities and non-numbers", () => {
    for (const value of [
      0.5,
      19.99,
      -0.01,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      "100",
      null,
    ]) {
      expect(MoneySchema.safeParse(value).success, String(value)).toBe(false);
    }
  });

  it("turns -0 into 0, so equality and serialisation agree", () => {
    expect(Object.is(MoneySchema.parse(-0), 0)).toBe(true);
  });
});

describe("roundMinor", () => {
  it("rounds ties half away from zero", () => {
    expect(roundMinor(0.5)).toBe(1);
    expect(roundMinor(-0.5)).toBe(-1);
    expect(roundMinor(1.5)).toBe(2);
    expect(roundMinor(2.5)).toBe(3);
    expect(roundMinor(-2.5)).toBe(-3);
  });

  it("rounds non-ties to the nearest integer", () => {
    expect(roundMinor(2.4)).toBe(2);
    expect(roundMinor(2.6)).toBe(3);
    expect(roundMinor(-2.4)).toBe(-2);
    expect(roundMinor(-2.6)).toBe(-3);
    expect(roundMinor(1234)).toBe(1234);
  });

  it("treats a tie that floating point stores just below .5 as a tie", () => {
    // 1.005 * 100 is 100.49999999999999 in binary floating point; a naive
    // Math.round gives 100 for a value that stands for 100.5.
    expect(1.005 * 100).toBeLessThan(100.5);
    expect(roundMinor(1.005 * 100)).toBe(101);
    expect(roundMinor(-1.005 * 100)).toBe(-101);
    expect(roundMinor(0.285 * 100)).toBe(29);
    expect(roundMinor(4.35 * 100)).toBe(435);
    expect(roundMinor(2.675 * 100)).toBe(268);
  });

  it("does not round up a value that is genuinely below the tie", () => {
    expect(roundMinor(267.4999)).toBe(267);
    expect(roundMinor(0.49)).toBe(0);
  });

  it("never returns -0", () => {
    expect(Object.is(roundMinor(-0.4), 0)).toBe(true);
    expect(Object.is(roundMinor(-0), 0)).toBe(true);
  });

  it("still rounds a near-tie up in a household's largest plausible amounts", () => {
    // 1,234,567.885 units of currency, as minor units derived from a rate.
    expect(roundMinor(123456788.5 - 1e-8)).toBe(123456789);
  });

  it("keeps large values exact and refuses results beyond 2^53 - 1", () => {
    expect(roundMinor(MAX)).toBe(MAX);
    expect(roundMinor(2 ** 51 + 0.5)).toBe(2 ** 51 + 1);
    expect(roundMinor(-(2 ** 51) - 0.5)).toBe(-(2 ** 51) - 1);
    expect(() => roundMinor(2 ** 53)).toThrow(RangeError);
  });

  it("refuses NaN and infinities", () => {
    expect(() => roundMinor(Number.NaN)).toThrow(RangeError);
    expect(() => roundMinor(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => roundMinor(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
  });
});
