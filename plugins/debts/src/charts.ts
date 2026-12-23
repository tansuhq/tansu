import { addMonths, type Month, monthsBetween } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import type { LiabilityStore } from "./liabilities.ts";
import { schedules } from "./provide.ts";

// What the pages show, computed on each request: a household's debts are few.

type Api = Pick<HostApi, "db" | "clock">;

const YEAR = 12;
/** The most x values a chart takes (docs/ui/declarative-spec.md). */
const MAX_MONTHS = 1000;

/** Each debt as its table shows it: the terms, this month and when it ends. */
export async function overview(api: Api, store: LiabilityStore) {
  const now = api.clock.month();
  return (await schedules(api, store)).map(({ liability: { nameKey: _key, ...liability }, schedule }) => {
    const last = schedule.at(-1);
    const current = schedule.find(({ month }) => month === now);
    const over = last !== undefined && last.month < now;
    return {
      ...liability,
      // Null when it has not started, or nobody said how much it is.
      balance: current?.balance ?? (over ? 0 : null),
      payment: current?.payment ?? null,
      paidOff: last?.balance === 0 ? last.month : null,
    };
  });
}

type Kpi = { value: number | null; previous: number | null };

/** What is owed this month, against the same month a year before; null when there was no debt to count. */
export async function owedNow(api: Api, store: LiabilityStore): Promise<Kpi> {
  const all = await schedules(api, store);
  const at = (month: Month) => {
    const known = all.filter(({ schedule }) => schedule[0] && schedule[0].month <= month);
    if (known.length === 0) return null;
    return known.reduce((sum, { schedule }) => sum + (schedule.find((row) => row.month === month)?.balance ?? 0), 0);
  };
  const now = api.clock.month();
  return { value: at(now), previous: at(addMonths(now, -YEAR)) };
}

/** What this month's instalments and payments come to, interest included. */
export async function paidNow(api: Api, store: LiabilityStore): Promise<{ value: number | null }> {
  const months = (await schedules(api, store)).flatMap(({ schedule }) =>
    schedule.filter(({ month }) => month === api.clock.month()),
  );
  return { value: months.length > 0 ? months.reduce((sum, { payment }) => sum + payment, 0) : null };
}

/**
 * What all the debts together come to, from the first one's start to the
 * last one's end: `owed` up to the current month, `planned` from it on.
 */
export async function owedChart(api: Api, store: LiabilityStore) {
  const now = api.clock.month();
  const totals = new Map<Month, number>();
  for (const { schedule } of await schedules(api, store))
    for (const { month, balance } of schedule) totals.set(month, (totals.get(month) ?? 0) + balance);
  const known = [...totals.keys()].sort();
  const [first, last] = [known[0], known.at(-1)];
  // Between two debts nothing is owed, which the chart shows as zero.
  const count = first && last ? Math.min(MAX_MONTHS, monthsBetween(first, last) + 1) : 0;
  const x = Array.from({ length: count }, (_, i) => addMonths(first as Month, i));
  const values = (shown: (month: Month) => boolean) =>
    x.map((month) => (shown(month) ? (totals.get(month) ?? 0) : null));
  return {
    x,
    series: [
      { key: "owed", values: values((month) => month <= now) },
      { key: "planned", values: values((month) => month >= now) },
    ],
  };
}
