import type { IsoDate, Money, Month } from "@tansuhq/contracts";
import type { Holding } from "./holdings.ts";

// How several holdings did as one portfolio, day by day. Pure. No tax: that
// is a country pack's (ADR 0013).

export type PortfolioDay = {
  date: IsoDate;
  value: Money;
  /** What the units held cost, purchase fees included. */
  cost: Money;
  /** What was made on it since the start: on the units held, on those sold, in dividends, minus the fees. */
  gain: Money;
  /**
   * The time-weighted return as an index that starts at 1: what one unit of
   * money left invested from the first day would be. Money put in or taken
   * out does not move it, nor do fees; dividends do.
   */
  index: number;
  /** How far the index is below its highest so far: -0.1 is 10% below. */
  drawdown: number;
  /** Days since the index was at its highest; 0 on such a day. */
  drawdownDays: number;
};

type Part = Pick<Holding, "days" | "transactions">;

/** The portfolio on every day something is known about one of its holdings, from the first trade on. */
export function portfolio(parts: readonly Part[]): PortfolioDay[] {
  const cash = Map.groupBy(
    parts.flatMap(({ transactions }) => transactions.filter(({ kind }) => kind === "dividend" || kind === "fee")),
    ({ date }) => date,
  );
  const known = parts.map(({ days }) => new Map(days.map((day) => [day.date, day])));
  const first = parts.reduce((min, { days }) => (days[0] && days[0].date < min ? days[0].date : min), "9999-12-31");
  const dates = [...new Set([...known.flatMap((days) => [...days.keys()]), ...cash.keys()])];

  const last = parts.map(() => ({ value: 0, cost: 0, realised: 0 }));
  let [value, received, index, highest, peak] = [0, 0, 1, 1, first];
  return dates
    .filter((date) => date >= first)
    .sort()
    .map((date) => {
      let made = 0;
      for (const [i, days] of known.entries()) {
        const day = days.get(date);
        if (!day) continue;
        made += (last[i]?.value ?? 0) * (day.growth - 1);
        last[i] = day;
      }
      for (const { kind, amount, fees } of cash.get(date) ?? []) {
        if (kind === "dividend") made += amount;
        received += kind === "dividend" ? amount - fees : -(amount + fees);
      }
      if (value > 0) index *= 1 + made / value;
      const sum = (field: "value" | "cost" | "realised") => last.reduce((total, part) => total + part[field], 0);
      value = sum("value");
      const cost = sum("cost");
      if (index >= highest) [highest, peak] = [index, date];
      return {
        ...{ date, value, cost, index },
        gain: value - cost + sum("realised") + received,
        drawdown: index / highest - 1,
        drawdownDays: daysBetween(peak, date),
      };
    });
}

const DAY = 24 * 60 * 60 * 1000;
const daysBetween = (from: IsoDate, to: IsoDate) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const [low, high] = [sorted[Math.floor((sorted.length - 1) / 2)], sorted[Math.floor(sorted.length / 2)]];
  return ((low ?? 0) + (high ?? 0)) / 2;
}

/** A drawdown's depth, zero or below, and how many days it has lasted. */
export type Drawdown = { depth: number; days: number };

/** The last day's drawdown, the deepest and the longest there were, and the median ones, over the days something was held. */
export function drawdowns(days: readonly PortfolioDay[]): Record<"now" | "worst" | "typical", Drawdown> | null {
  const held = days.filter(({ value }) => value > 0);
  const last = held.at(-1);
  if (!last) return null;
  const [depths, lengths] = [held.map(({ drawdown }) => drawdown), held.map(({ drawdownDays }) => drawdownDays)];
  return {
    now: { depth: last.drawdown, days: last.drawdownDays },
    worst: {
      depth: depths.reduce((low, depth) => Math.min(low, depth), 0),
      days: lengths.reduce((high, length) => Math.max(high, length), 0),
    },
    typical: { depth: median(depths), days: median(lengths) },
  };
}

/** The last day known before `month` starts; null when the portfolio is younger. */
export const before = (days: readonly PortfolioDay[], month: Month): PortfolioDay | null =>
  days.findLast(({ date }) => date < month) ?? null;
