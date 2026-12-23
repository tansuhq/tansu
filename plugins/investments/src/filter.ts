import { MonthSchema } from "@tansuhq/contracts";
import { isId } from "@tansuhq/sdk";
import { eq, gte, lte, type SQL } from "drizzle-orm";
import type { prices, transactions } from "./schema.ts";

export const monthOf = ({ date }: { date: string }): string => date.slice(0, 7);

/** What a page's filters ask for: months, both included, and one instrument; null for one left open. */
export type Filter = { from: string | null; to: string | null; instrumentId: number | null };

const isMonth = (value: string) => MonthSchema.safeParse(value).success;

/** `from`, `to` and `instrumentId` of a query string; a string says what is wrong with them. */
export function readFilter(query: Record<string, string | undefined>): Filter | string {
  // A filter left empty is one the user did not set.
  const given = (name: string) => query[name] || null;
  const [from, to, instrument] = [given("from"), given("to"), given("instrumentId")];
  if (![from, to].every((month) => month === null || isMonth(month))) return "from and to are YYYY-MM months";
  const instrumentId = instrument === null ? null : Number(instrument);
  if (instrumentId !== null && !isId(instrumentId)) return "instrumentId is an instrument's id";
  return { from, to, instrumentId };
}

/** The rows of a dated table that pass a filter, as conditions. */
export const passes = (
  table: typeof prices | typeof transactions,
  { from, to, instrumentId }: Filter,
): (SQL | undefined)[] => [
  from === null ? undefined : gte(table.date, `${from}-01`),
  to === null ? undefined : lte(table.date, `${to}-31`),
  instrumentId === null ? undefined : eq(table.instrumentId, instrumentId),
];
