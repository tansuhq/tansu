import { addMonths, type Month, monthsBetween } from "@tansuhq/contracts";
import { type Holding, readHoldings } from "./holdings.ts";
import { before, drawdowns, type PortfolioDay, portfolio } from "./performance.ts";

// What the KPIs, charts and tables show, computed on each request.

type Api = Parameters<typeof readHoldings>[0];

/** The most x values a chart takes, and slices a pie (docs/ui/declarative-spec.md). */
const MAX_MONTHS = 1000;
const MAX_ITEMS = 200;

/** What each instrument held today is worth; the colour goes by its id, so it stays when another is sold. */
export async function allocation(api: Api) {
  const all = await readHoldings(api, api.clock.today());
  const items = all.map(({ instrument: { id, name }, days }: Holding) => ({
    ...{ key: String(id), label: name, value: days.at(-1)?.value ?? 0, order: id },
  }));
  return { items: items.filter(({ value }) => value > 0).slice(0, MAX_ITEMS) };
}

/** Every month from the first day's to the current one, and the days of each. */
function byMonth(days: readonly PortfolioDay[], now: Month): { x: Month[]; at: Map<Month, PortfolioDay[]> } {
  const [first] = days;
  if (!first) return { x: [], at: new Map() };
  const count = Math.min(MAX_MONTHS, monthsBetween(first.date.slice(0, 7), now) + 1);
  const x = Array.from({ length: count }, (_, i) => addMonths(now, i + 1 - count));
  return { x, at: Map.groupBy(days, ({ date }) => date.slice(0, 7)) };
}

/** The portfolio at the end of every month, and today for the current one. */
export const monthEnds = (days: readonly PortfolioDay[], now: Month) =>
  byMonth(days, now).x.map((month) => ({ month, day: before(days, addMonths(month, 1)) }));

/** What a page's blocks ask for, by path, each from the portfolio's days up to today. */
const SHOWN: Record<string, (days: PortfolioDay[], now: Month) => object> = {
  "/kpi/value": (days, now) => ({
    value: days.at(-1)?.value ?? null,
    previous: before(days, now)?.value ?? null,
  }),
  "/kpi/gain": (days) => ({ value: days.at(-1)?.gain ?? null }),
  "/kpi/return": (days) => ({ value: days.length > 0 ? (days.at(-1)?.index ?? 1) - 1 : null }),
  "/kpi/drawdown": (days) => ({ value: drawdowns(days)?.now.depth ?? null }),
  "/drawdowns": (days) => ({
    rows: Object.entries(drawdowns(days) ?? {}).map(([id, drawdown]) => ({ id, ...drawdown })),
  }),

  /** At each month's end, what the portfolio is worth and what it cost. */
  "/series/value": (days, now) => {
    const ends = monthEnds(days, now);
    return {
      x: ends.map(({ month }) => month),
      series: (["value", "cost"] as const).map((key) => ({ key, values: ends.map(({ day }) => day?.[key] ?? null) })),
    };
  },

  /** The deepest drawdown of each month; the last one known in a month without a price. */
  "/series/drawdown": (days, now) => {
    const { x, at } = byMonth(days, now);
    const values = x.map((month) => {
      const held = (at.get(month) ?? []).filter(({ value }) => value > 0);
      if (held.length > 0) return Math.min(...held.map(({ drawdown }) => drawdown));
      const last = before(days, addMonths(month, 1));
      return last && last.value > 0 ? last.drawdown : null;
    });
    return { x, series: [{ key: "drawdown", values }] };
  },
};

/** The same, reading the holdings: every instrument's, or one's. */
export const PERFORMANCE = Object.fromEntries(
  Object.entries(SHOWN).map(([path, show]) => [
    path,
    async (api: Api, instrumentId: number | null) => {
      const all = await readHoldings(api, api.clock.today(), instrumentId);
      return show(portfolio(all), api.clock.month());
    },
  ]),
);
