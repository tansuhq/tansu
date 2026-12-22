import { addMonths, IncomeKindSchema, monthsBetween, monthsInRange } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { and, count, eq, gte, lte, sql } from "drizzle-orm";
import { isMonth } from "./entries.ts";
import { entries, sources } from "./schema.ts";

type Api = Pick<HostApi, "db" | "clock">;

const YEAR = 12;
const MAX_MONTHS = 600;
const amount = sql<number>`coalesce(sum(${entries.amount}), 0)`.mapWith(Number);

/**
 * Each month's income by kind, as a chart: the last twelve months or the ones
 * asked for, the current one included. A month without data is a gap, not a
 * zero. A string says what is wrong with the query.
 */
export async function monthlyByKind(
  { db, clock }: Api,
  query: Record<string, string | undefined>,
): Promise<{ x: string[]; series: { key: string; values: (number | null)[] }[] } | string> {
  // An end left empty is one the user did not set.
  const [asked, until] = [query.from || null, query.to || null];
  if (![asked, until].every((month) => month === null || isMonth(month))) return "from and to are YYYY-MM months";
  const now = clock.month();
  const to = until !== null && until < now ? until : now;
  const from = asked ?? addMonths(to, 1 - YEAR);
  if (monthsBetween(from, to) >= MAX_MONTHS) return `at most ${MAX_MONTHS} months`;

  const sums = await db
    .select({ month: entries.month, kind: sources.kind, amount })
    .from(entries)
    .innerJoin(sources, eq(sources.id, entries.sourceId))
    .where(and(gte(entries.month, from), lte(entries.month, to)))
    .groupBy(entries.month, sources.kind);
  const recorded = new Set(sums.map(({ month }) => month));
  const byKind = new Map(sums.map((row) => [`${row.month} ${row.kind}`, row.amount]));
  const x = from > to ? [] : [...monthsInRange({ from, to })];
  return {
    x,
    series: IncomeKindSchema.options.map((kind) => ({
      key: kind,
      values: x.map((month) => (recorded.has(month) ? (byKind.get(`${month} ${kind}`) ?? 0) : null)),
    })),
  };
}

/** The last complete month, against the same month a year before; null when nothing was recorded. */
export async function lastMonth({ db, clock }: Api): Promise<{ value: number | null; previous: number | null }> {
  const received = async (month: string) => {
    const [row] = await db.select({ rows: count(), amount }).from(entries).where(eq(entries.month, month));
    return row && row.rows > 0 ? row.amount : null;
  };
  const month = addMonths(clock.month(), -1);
  const value = await received(month);
  return { value, previous: value === null ? null : await received(addMonths(month, -YEAR)) };
}
