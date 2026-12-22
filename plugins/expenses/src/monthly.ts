import type { HostApi } from "@tansuhq/sdk";
import { monthlySeries } from "./contracts.ts";
import { chartMonths } from "./range.ts";

/**
 * Each month's spending, fixed and flexible, as a chart: the last twelve
 * months or the ones asked for, the current one included. A month without
 * data is a gap, not a zero.
 */
export async function monthlyChart(
  api: Pick<HostApi, "db" | "clock">,
  query: Record<string, string | undefined>,
): Promise<{ x: string[]; series: { key: string; values: (number | null)[] }[] } | string> {
  const range = chartMonths(query, api.clock.month());
  if (typeof range === "string") return range;
  const months = range.from > range.to ? [] : await monthlySeries(api, range);
  const values = (amount: (month: (typeof months)[number]) => number) =>
    months.map((month) => (month.byCategory.length === 0 ? null : amount(month)));
  return {
    x: months.map(({ month }) => month),
    series: [
      { key: "fixed", values: values(({ fixed }) => fixed) },
      { key: "flexible", values: values(({ total, fixed }) => total - fixed) },
    ],
  };
}
