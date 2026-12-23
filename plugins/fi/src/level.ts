import { addMonths, type Month } from "@tansuhq/contracts";

// The one estimate of "where this monthly series is now" (rule 26).

const WINDOW = 12;
const HALF_LIFE = 3;

/**
 * The level at each point: a mean over the last twelve months, which takes
 * the seasons out, then a moving average that halves a point's weight every
 * three, so that one odd month moves it over a few and not at once. The first
 * eleven average what there is.
 */
export function recentLevel(values: readonly number[]): number[] {
  const weight = 1 - 0.5 ** (1 / HALF_LIFE);
  const out: number[] = [];
  let sum = 0;
  let level = 0;
  for (const [i, value] of values.entries()) {
    sum += value - (values[i - WINDOW] ?? 0);
    const mean = sum / Math.min(i + 1, WINDOW);
    level = i === 0 ? mean : weight * mean + (1 - weight) * level;
    out.push(level);
  }
  return out;
}

/** The latest level, or null for a series without values. */
export const currentLevel = (values: readonly number[]): number | null => recentLevel(values).at(-1) ?? null;

export type Growth = { rate: number; years: number };

/**
 * How fast spending grew: the last twelve months against the same twelve up
 * to three years earlier, as a yearly rate. Null under two years of history.
 * It is shown beside the parameter and never projected (rule 26).
 */
export function observedGrowth(series: readonly { month: Month; value: number }[]): Growth | null {
  const [first, last] = [series[0], series.at(-1)];
  if (!first || !last) return null;
  const years = [3, 2, 1].find((n) => addMonths(last.month, -12 * n - 11) >= first.month);
  if (!years) return null;
  const total = (end: Month) => {
    const start = addMonths(end, -11);
    return series.reduce((sum, { month, value }) => (month >= start && month <= end ? sum + value : sum), 0);
  };
  const [recent, past] = [total(last.month), total(addMonths(last.month, -12 * years))];
  return recent > 0 && past > 0 ? { rate: (recent / past) ** (1 / years) - 1, years } : null;
}
