import { z } from "zod";

/** A safe integer: minor units of the instance's base currency (ADR 0019). */
export type Money = number;

/**
 * Money in minor units, either sign. A field that must be positive says so
 * on top of this schema. `-0` becomes `0`, so `Object.is` and JSON agree.
 * Rule 21, docs/architecture/rules-registry.md.
 */
export const MoneySchema = z
  .number()
  .refine(Number.isSafeInteger, { message: "money must be a safe integer of minor units" })
  .transform((value): Money => value || 0);

/** Money that is never below zero: a balance, a payment. */
export const NonNegativeMoneySchema = MoneySchema.refine((value) => value >= 0, {
  message: "money must not be negative",
});

/**
 * Rounds a value derived from rates or prices to minor units, half away
 * from zero. A tie that binary floating point stores a few units in the
 * last place below .5 (`1.005 * 100` is `100.49999999999999`) still counts
 * as a tie, because the value it stands for is one.
 */
export function roundMinor(value: number): Money {
  if (!Number.isFinite(value)) throw new RangeError(`roundMinor: ${value} is not a finite number`);
  const magnitude = Math.abs(value);
  // From 2^52 up every double is an integer: nothing to round.
  if (magnitude >= 2 ** 52) {
    if (!Number.isSafeInteger(value)) throw new RangeError(`roundMinor: ${value} is beyond a safe integer`);
    return value;
  }
  const floor = Math.floor(magnitude);
  // Eight ulps of the value's magnitude covers the error of a multiplication
  // or two. The cap keeps it far below any fraction of a minor unit that
  // means something; it starts to bind above about 10^9 minor units, where a
  // near-tie may round down by one minor unit.
  const tolerance = Math.min(8 * Number.EPSILON * Math.max(magnitude, 1), 1e-6);
  const rounded = magnitude - floor >= 0.5 - tolerance ? floor + 1 : floor;
  const result = Math.sign(value) * rounded;
  if (!Number.isSafeInteger(result)) throw new RangeError(`roundMinor: ${value} is beyond a safe integer`);
  return result || 0;
}
