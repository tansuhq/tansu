import { z } from "zod";

/** `YYYY-MM`: the key of every monthly series (ADR 0019). */
export type Month = string;
/** `YYYY-MM-DD`, a real calendar date. */
export type IsoDate = string;
/** How much of an `IsoDate` is known: a month-precision date is the 1st. */
export type Precision = "day" | "month";
/** A fraction: 0.26 means 26%. */
export type Rate = number;
/** Inclusive on both ends; `from <= to`; at most `MAX_RANGE_MONTHS` months. */
export type MonthRange = { from: Month; to: Month };

export const MAX_RANGE_MONTHS = 600;

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const isLeapYear = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const daysInMonth = (year: number, month: number) =>
  month === 2 ? (isLeapYear(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;

// Months since 0001-01, or null when the string is not a valid month.
function monthIndex(month: string): number | null {
  const match = MONTH.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  if (year < 1) return null;
  return (year - 1) * 12 + Number(match[2]) - 1;
}

function requireIndex(month: string): number {
  const index = monthIndex(month);
  if (index === null) throw new RangeError(`"${month}" is not a YYYY-MM month`);
  return index;
}

function fromIndex(index: number): Month {
  const year = Math.floor(index / 12) + 1;
  if (year < 1 || year > 9999) throw new RangeError(`month index ${index} is outside 0001-01..9999-12`);
  return `${String(year).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export const MonthSchema = z.string().refine((value) => monthIndex(value) !== null, {
  message: "month must be YYYY-MM, with a month from 01 to 12",
});

export const IsoDateSchema = z.string().refine(
  (value) => {
    const match = DATE.exec(value);
    if (!match) return false;
    const year = Number(match[1]);
    return year >= 1 && Number(match[3]) <= daysInMonth(year, Number(match[2]));
  },
  { message: "date must be a real calendar date, YYYY-MM-DD" },
);

export const PrecisionSchema = z.enum(["day", "month"]);

// z.number() already refuses NaN and the infinities.
export const RateSchema = z.number();

export const MonthRangeSchema = z.object({ from: MonthSchema, to: MonthSchema }).superRefine(({ from, to }, ctx) => {
  const start = monthIndex(from);
  const end = monthIndex(to);
  // A malformed end is already reported by MonthSchema.
  if (start === null || end === null) return;
  if (end < start) ctx.addIssue({ code: "custom", message: "from must not be after to", path: ["to"] });
  else if (end - start >= MAX_RANGE_MONTHS)
    ctx.addIssue({ code: "custom", message: `a range spans at most ${MAX_RANGE_MONTHS} months`, path: ["to"] });
});

/** The month `count` months after `month` (before, when negative). */
export function addMonths(month: Month, count: number): Month {
  if (!Number.isInteger(count)) throw new RangeError(`addMonths: ${count} is not an integer`);
  return fromIndex(requireIndex(month) + count);
}

/** How many months `to` is after `from`: 0 for the same month, negative when before. */
export function monthsBetween(from: Month, to: Month): number {
  return requireIndex(to) - requireIndex(from);
}

/** Every month of an inclusive range, ascending. */
export function* monthsInRange(range: MonthRange): Generator<Month> {
  const parsed = MonthRangeSchema.safeParse(range);
  if (!parsed.success) throw new RangeError(`monthsInRange: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  const start = requireIndex(parsed.data.from);
  const end = requireIndex(parsed.data.to);
  for (let index = start; index <= end; index++) yield fromIndex(index);
}
