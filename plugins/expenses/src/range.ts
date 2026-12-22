import { MonthSchema } from "@tansuhq/contracts";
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

/** The transactions dated in `range`, as conditions. */
export const inRange = ({ from, to }: Range): (SQL | undefined)[] => [
  from === null ? undefined : gte(transactions.date, `${from}-01`),
  to === null ? undefined : lte(transactions.date, `${to}-31`),
];
