import { addMonths, type Money, type Month, monthsBetween, roundMinor } from "@tansuhq/contracts";
import type { Pools } from "./household.ts";
import type { FundPlan, PensionStep } from "./rules.ts";

// The engine (docs/model.md): month by month from today to the last month
// asked for. Work, then the years without it, on what was saved, on the
// pension fund and at last on the state pension. Plain arithmetic: whatever
// comes from a contract was read before. Amounts are nominal, in minor units
// with fractions, and rounded on the way out.

export type SimulationInput = {
  now: Month;
  end: Month;
  /** The last month of work. */
  workEnds: Month;
  pools: Pools;
  /** What a month of work leaves to invest; negative when it takes from the savings. */
  monthlySavings: number;
  /** Put into the pension fund every month of work, the employer's part included. */
  fundContribution: number;
  /** What a month costs today, loan instalments apart: it grows by `expenseGrowth`. */
  spending: number;
  /** The instalments due, by month: they do not grow. */
  instalments: ReadonlyMap<Month, number>;
  /** Income that goes on after work, the same every month. */
  otherIncome: number;
  /** Net, in today's prices: raised by `inflation` until each month it is paid in. */
  pension: readonly PensionStep[];
  /** Yearly rates. */
  expenseGrowth: number;
  inflation: number;
  investmentReturn: number;
  fundReturn: number;
  /** The tax on a gain, by calendar year. */
  gainsTax: ReadonlyMap<number, number>;
  fundReturnsTax: number;
  /** The tax on the paid-in part of what the fund pays, by month. */
  payoutTax: (month: Month) => number;
  fundPlan: FundPlan;
};

/** Where a month without work gets its money; `investments` before the tax on the sale. */
export type Sources = { other: Money; pension: Money; fund: Money; cash: Money; investments: Money };
export type SimulatedMonth = {
  month: Month;
  investments: Money;
  cash: Money;
  fund: Money;
  /** Null today and while work lasts: the salary is not simulated. */
  spent: Money | null;
  sources: Sources | null;
};
export type Simulation = {
  months: SimulatedMonth[];
  /** The month nothing is left to spend, and the simulation stops; null when it never comes. */
  depleted: Month | null;
  /** The first month of the fund's income, null when it never pays one. */
  fundIncomeFrom: Month | null;
  /** The months of the redemptions that paid something. */
  redemptions: Month[];
};

/** Under half a minor unit there is nothing left. */
const NOTHING = 0.5;
export const monthlyRate = (yearly: number): number => (1 + yearly) ** (1 / 12) - 1;

export function simulate(input: SimulationInput): Simulation {
  const { now, workEnds, fundPlan } = input;
  const { payout } = fundPlan;
  const growth = {
    investments: monthlyRate(input.investmentReturn),
    fund: monthlyRate(input.fundReturn) * (1 - input.fundReturnsTax),
    spending: monthlyRate(input.expenseGrowth),
    prices: monthlyRate(input.inflation),
  };
  let { investments, cost, cash, fund, fundPaidIn } = input.pools;
  let instalment = 0;
  let fundIncomeFrom: Month | null = null;
  const redemptions: Month[] = [];

  const snapshot = (month: Month, spent: number | null, sources: Sources | null): SimulatedMonth => ({
    month,
    investments: roundMinor(investments),
    cash: roundMinor(cash),
    fund: roundMinor(fund),
    spent: spent === null ? null : roundMinor(spent),
    sources,
  });
  /** Takes `amount` out of the fund: what arrives is less the tax on its paid-in part. */
  const draw = (amount: number, month: Month): number => {
    const paidIn = fund > 0 ? amount * (fundPaidIn / fund) : 0;
    fund = Math.max(0, fund - amount);
    fundPaidIn = Math.max(0, fundPaidIn - paidIn);
    return amount - paidIn * input.payoutTax(month);
  };
  /** Pays `gap` from the cash, then by selling; a negative one is money left over, and is invested. */
  const settle = (gap: number, month: Month) => {
    const fromCash = Math.min(cash, Math.max(0, gap));
    cash -= fromCash;
    const missing = gap - fromCash;
    if (missing <= 0) {
      investments -= missing;
      cost -= missing;
      return { cash: fromCash, sold: 0, empty: gap > 0 && investments + cash < NOTHING };
    }
    const gainShare = investments > cost ? 1 - cost / investments : 0;
    const tax = input.gainsTax.get(Number(month.slice(0, 4))) ?? 0;
    const sold = Math.min(missing / (1 - tax * gainShare), investments);
    cost -= investments > 0 ? cost * (sold / investments) : 0;
    investments -= sold;
    return { cash: fromCash, sold, empty: investments + cash < NOTHING };
  };
  const months = [snapshot(now, null, null)];
  const ended = (depleted: Month | null): Simulation => ({ months, depleted, fundIncomeFrom, redemptions });

  for (let k = 1; k <= monthsBetween(now, input.end); k++) {
    const month = addMonths(now, k);

    // 1. What is invested grows. The fund stops at its first payout, so that
    // equal instalments empty it in the last month of the window.
    investments *= 1 + growth.investments;
    if (!payout || month < payout.from) fund *= 1 + growth.fund;

    // 2. A month of work: what a salary nobody simulates leaves goes in, or
    // what it lacks comes out.
    if (month <= workEnds) {
      fund += input.fundContribution;
      fundPaidIn += input.fundContribution;
      const { empty } = settle(-input.monthlySavings, month);
      months.push(snapshot(month, null, null));
      if (empty) return ended(month);
      continue;
    }

    // 3. A month without: what it costs, and what comes in before touching the savings.
    const spent = input.spending * (1 + growth.spending) ** k + (input.instalments.get(month) ?? 0);
    const step = input.pension.findLast(({ from }) => from <= month);
    const pension = (step?.monthly ?? 0) * (1 + growth.prices) ** k;
    let fromFund = 0;
    for (const { month: due, share } of fundPlan.redemptions)
      if (due === month && fund > NOTHING) {
        fromFund += draw(fund * share, month);
        redemptions.push(month);
      }
    if (payout && month >= payout.from && month <= payout.to && fund > NOTHING) {
      if (month === payout.from) instalment = (fund * payout.share) / (monthsBetween(payout.from, payout.to) + 1);
      fromFund += draw(Math.min(instalment, fund), month);
      fundIncomeFrom ??= month;
    }

    // 4. The savings pay the rest, or take what is left over.
    const drawn = settle(spent - input.otherIncome - pension - fromFund, month);
    months.push(
      snapshot(month, spent, {
        other: roundMinor(input.otherIncome),
        pension: roundMinor(pension),
        fund: roundMinor(fromFund),
        cash: roundMinor(drawn.cash),
        investments: roundMinor(drawn.sold),
      }),
    );
    if (drawn.empty) return ended(month);
  }
  return ended(null);
}
