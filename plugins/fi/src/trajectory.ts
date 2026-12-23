import { addMonths, type Money, type Month, roundMinor } from "@tansuhq/contracts";
import type { Household } from "./household.ts";
import { currentLevel, recentLevel } from "./level.ts";
import { monthlyRate } from "./simulate.ts";

// Progress towards independence: what can be spent against what would pay
// for a life at the withdrawal rate, so far and at the pace of today.

/** How far ahead the projection looks for the crossing. */
const HORIZON = 600;
/** The runway needs a whole year behind it: fewer months swing with the seasons. */
const FULL_YEAR = 12;

export type TrajectoryMonth = { month: Month; investable: Money; target: Money; projected: boolean };
export type Trajectory = {
  months: TrajectoryMonth[];
  /** The latest actual month's share of its target. */
  progress: number;
  /** The first month what is owned reaches the target, already or in the projection; null when it never does. */
  reached: Month | null;
};
export type Assumptions = {
  withdrawalRate: number;
  investmentReturn: number;
  expenseGrowth: number;
  /** A month; null for the level the household's own months show. */
  monthlySavings: Money | null;
};

/** The household as it was known at the end of `month`. */
export function asOf(household: Household, month: Month): Household {
  const until = <T extends { month: Month }>(rows: readonly T[]) => rows.filter((row) => row.month <= month);
  return {
    ...household,
    now: month,
    outgoings: until(household.outgoings),
    balance: until(household.balance),
    investable: until(household.investable),
  };
}

/** Null while there is no month with both an amount to spend and a level of spending. */
export function trajectory(household: Household, assumptions: Assumptions): Trajectory | null {
  const levels = recentLevel(household.outgoings.map(({ total }) => total));
  const months: TrajectoryMonth[] = [];
  let seen = -1;
  for (const { month, value } of household.investable) {
    while ((household.outgoings[seen + 1]?.month ?? "9999-12") <= month) seen++;
    const level = levels[seen] ?? 0;
    if (level <= 0) continue;
    const target = (12 * level) / assumptions.withdrawalRate;
    months.push({ month, investable: value, target: roundMinor(target), projected: false });
  }
  const last = months.at(-1);
  if (!last) return null;
  const progress = last.investable / last.target;
  const past = months.find(({ investable, target }) => investable >= target);
  const growth = monthlyRate(assumptions.investmentReturn);
  const savings = assumptions.monthlySavings ?? currentLevel(household.balance.map(({ saved }) => saved)) ?? 0;
  let { investable, target } = last;
  // Once there, or going nowhere, there is nothing to project.
  if (progress >= 1 || investable * growth + savings <= 0) return { months, progress, reached: past?.month ?? null };
  for (let k = 1; k <= HORIZON; k++) {
    investable = investable * (1 + growth) + savings;
    target *= 1 + monthlyRate(assumptions.expenseGrowth);
    const month = addMonths(last.month, k);
    months.push({ month, investable: roundMinor(investable), target: roundMinor(target), projected: true });
    if (investable >= target) return { months, progress, reached: past?.month ?? month };
  }
  return { months, progress, reached: past?.month ?? null };
}

export type RunwayMonth = { month: Month; total: number | null; fixed: number | null };

/** For how many months what could be spent then would have paid for a life as it was then, with nothing coming in and nothing growing. */
export function runway({ outgoings, investable }: Pick<Household, "outgoings" | "investable">): RunwayMonth[] {
  const levels = (values: number[]) =>
    new Map(recentLevel(values).flatMap((level, i) => (i < FULL_YEAR - 1 ? [] : [[outgoings[i]?.month, level]])));
  const total = levels(outgoings.map((row) => row.total));
  const fixed = levels(outgoings.map((row) => row.fixed));
  const ratio = (value: number, level = 0) => (level > 0 ? Math.max(0, value) / level : null);
  return investable
    .map(({ month, value }) => ({
      month,
      total: ratio(value, total.get(month)),
      fixed: ratio(value, fixed.get(month)),
    }))
    .filter((row) => row.total !== null || row.fixed !== null);
}
