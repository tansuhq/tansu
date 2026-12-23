import { type Money, type Month, MonthSchema } from "@tansuhq/contracts";

/** A loan repaid in equal monthly instalments. */
export type Terms = {
  /** What was borrowed, in minor units. */
  principal: Money;
  /** The nominal yearly rate: 0.03 is 3%. A month's is a twelfth of it. */
  rate: number;
  /** How many there are, one a month. */
  instalments: number;
  /** The month of the first one; the money came the month before. */
  firstMonth: Month;
};

export const MAX_INSTALMENTS = 600;

const isWhole = (value: unknown, max: number): boolean =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max;

const CHECKS: { [field in keyof Terms]: (value: unknown) => boolean } = {
  principal: (value) => isWhole(value, Number.MAX_SAFE_INTEGER),
  rate: (value) => typeof value === "number" && value >= 0 && value <= 1,
  instalments: (value) => isWhole(value, MAX_INSTALMENTS),
  // Years from 1000 to 2999: a schedule never leaves four digits.
  firstMonth: (value) => MonthSchema.safeParse(value).success && /^[12]/.test(value as string),
};
const FIELDS = Object.keys(CHECKS) as (keyof Terms)[];

export const NO_TERMS = { principal: null, rate: null, instalments: null, firstMonth: null };

/**
 * The terms in a form's body or an import's line: all of them, or null when
 * every one is empty. Otherwise the fields that are missing or wrong.
 */
export function readTerms(values: Readonly<Record<string, unknown>>): Terms | null | { wrong: (keyof Terms)[] } {
  if (FIELDS.every((field) => values[field] == null)) return null;
  const wrong = FIELDS.filter((field) => !CHECKS[field](values[field]));
  if (wrong.length > 0) return { wrong };
  return Object.fromEntries(FIELDS.map((field) => [field, values[field]])) as Terms;
}
