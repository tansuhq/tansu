import { addMonths, monthsBetween } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { and, count, gte, lte, sql } from "drizzle-orm";
import { monthlySeries } from "./contracts.ts";
import { RANGE_PROBLEM, readRange } from "./range.ts";
import { transactions } from "./schema.ts";

type Api = Pick<HostApi, "db" | "clock">;
/** What a `kpi` block takes: without `previous` it shows no comparison. */
export type Kpi = { value: number | null; previous: number | null };

const YEAR = 12;
const MAX_MONTHS = 120;

/** What was spent from the first of `month` to its day `day`, or null when nothing was recorded. */
async function spent({ db }: Api, month: string, day = "31"): Promise<number | null> {
  const [row] = await db
    .select({ rows: count(), amount: sql<number>`coalesce(sum(${transactions.amount}), 0)`.mapWith(Number) })
    .from(transactions)
    .where(and(gte(transactions.date, `${month}-01`), lte(transactions.date, `${month}-${day}`)));
  return row && row.rows > 0 ? row.amount : null;
}

/**
 * The current month so far, against the same days a year before. A row known
 * only by its month is dated the first, so it counts from the first day, in
 * both years. On 29 February the other side is the whole of a 28-day month.
 */
export async function thisMonth(api: Api): Promise<Kpi> {
  const today = api.clock.today();
  const month = today.slice(0, 7);
  const day = today.slice(8);
  const value = await spent(api, month, day);
  const previous = await spent(api, addMonths(month, -YEAR), day);
  if (value !== null) return { value, previous };
  // Nothing yet this month is zero, unless nothing was ever recorded.
  const anything = await api.db.select({ id: transactions.id }).from(transactions).limit(1);
  return anything.length > 0 ? { value: 0, previous } : { value: null, previous: null };
}

/** The last complete month, against the same month a year before. */
export async function lastMonth(api: Api): Promise<Kpi> {
  const month = addMonths(api.clock.month(), -1);
  const value = await spent(api, month);
  return { value, previous: value === null ? null : await spent(api, addMonths(month, -YEAR)) };
}

/**
 * Each month next to the same one a year before, as a chart: the last twelve,
 * or the ones asked for. Complete months only: the one in progress would pull
 * the trend down. A month without data is a gap, not a zero.
 */
export async function lastYearSeries(api: Api, query: Record<string, string | undefined>) {
  const range = readRange(query);
  if (!range) return RANGE_PROBLEM;
  const complete = addMonths(api.clock.month(), -1);
  const to = range.to !== null && range.to < complete ? range.to : complete;
  const from = range.from ?? addMonths(to, 1 - YEAR);
  const months = monthsBetween(from, to) + 1;
  if (months > MAX_MONTHS) return `at most ${MAX_MONTHS} months`;
  const totals =
    months < 1
      ? []
      : (await monthlySeries(api, { from: addMonths(from, -YEAR), to })).map(({ month, status, total }) => ({
          month,
          total: status === "none" ? null : total,
        }));
  const asked = totals.slice(YEAR);
  return {
    x: asked.map(({ month }) => month),
    series: [
      { key: "total", values: asked.map(({ total }) => total) },
      { key: "lastYear", values: totals.slice(0, asked.length).map(({ total }) => total) },
    ],
  };
}
