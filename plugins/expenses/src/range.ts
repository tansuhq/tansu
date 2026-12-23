import { addMonths, MonthSchema, monthsBetween } from "@tansuhq/contracts";
import { gte, lte, type SQL } from "drizzle-orm";
import { transactions } from "./schema.ts";

/** The months a page's filter asks for, both included; null for an end left open. */
export type Range = { from: string | null; to: string | null };

/** `from` and `to` of a query string, or null when one is not a month. An empty one is one the user did not set. */
export function readRange(query: Record<string, string | undefined>): Range | null {
  const range = { from: query.from || null, to: query.to || null };
  const valid = [range.from, range.to].every((month) => month === null || MonthSchema.safeParse(month).success);
  return valid ? range : null;
}
export const RANGE_PROBLEM = "from and to are YYYY-MM months";

const YEAR = 12;
const MAX_MONTHS = 600;

/**
 * The months a chart by month shows, or what is wrong with the query: the
 * ones asked for, up to `latest`, or the twelve that end there. `from` is
 * after `to` when all that was asked for is after `latest`.
 */
export function chartMonths(
  query: Record<string, string | undefined>,
  latest: string,
): { from: string; to: string } | string {
  const range = readRange(query);
  if (!range) return RANGE_PROBLEM;
  const to = range.to !== null && range.to < latest ? range.to : latest;
  const from = range.from ?? addMonths(to, 1 - YEAR);
  return monthsBetween(from, to) >= MAX_MONTHS ? `at most ${MAX_MONTHS} months` : { from, to };
}

/** The transactions dated in `range`, as conditions. */
export const inRange = ({ from, to }: Range): (SQL | undefined)[] => [
  from === null ? undefined : gte(transactions.date, `${from}-01`),
  to === null ? undefined : lte(transactions.date, `${to}-31`),
];
