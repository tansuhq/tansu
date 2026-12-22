import {
  type ContractImplementation,
  type MonthlyIncome,
  type MonthlyIncomeRow,
  type MonthRange,
  monthsInRange,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { and, asc, gte, lte, sql } from "drizzle-orm";
import { entries } from "./schema.ts";
import type { SourceStore } from "./sources.ts";

/** Announces a write to the contract's consumers; without `months`, every month may have changed. */
export const announceChanges = (api: Pick<HostApi, "emit">) => (months?: string[]) =>
  api.emit("contract.changed", { contractId: "monthly-income@1", ...(months ? { months } : {}) });

/** One entry per month of the range, the months without rows filled in. */
export async function monthlySeries(
  { db, clock }: Pick<HostApi, "db" | "clock">,
  range: MonthRange,
): Promise<MonthlyIncomeRow[]> {
  const sums = await db
    .select({
      month: entries.month,
      sourceId: entries.sourceId,
      amount: sql<number>`sum(${entries.amount})`.mapWith(Number),
    })
    .from(entries)
    .where(and(gte(entries.month, range.from), lte(entries.month, range.to)))
    .groupBy(entries.month, entries.sourceId)
    .orderBy(asc(entries.sourceId));

  const now = clock.month();
  const series = new Map<string, MonthlyIncomeRow>();
  for (const month of monthsInRange(range))
    series.set(month, { month, status: month === now ? "partial" : "none", total: 0, bySource: [] });
  for (const { month, sourceId, amount } of sums) {
    const row = series.get(month) as MonthlyIncomeRow;
    row.status = month < now ? "complete" : "partial";
    row.total += amount;
    row.bySource.push({ sourceId: String(sourceId), amount });
  }
  return [...series.values()];
}

/** Provides `monthly-income@1`, whose ids are the table's as strings. */
export function provideIncome(api: Pick<HostApi, "db" | "clock" | "provide">, { list }: SourceStore): void {
  const implementation: ContractImplementation<MonthlyIncome> = {
    series: (range) => monthlySeries(api, range),
    sources: async () => (await list()).map(({ id, name, kind }) => ({ id: String(id), name, kind })),
  };
  api.provide("monthly-income@1", implementation);
}
