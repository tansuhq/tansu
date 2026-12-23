import { addMonths, type Money, type Month, monthsBetween, roundMinor } from "@tansuhq/contracts";
import type { HostApi, Instance } from "@tansuhq/sdk";
import { type Household, readHousehold } from "./household.ts";
import { currentLevel, type Growth, observedGrowth } from "./level.ts";
import { blocksSimulationOnly, type Parameters, type Problem, type Query, readParameters } from "./parameters.ts";
import { type Missing, missingRules, planFund, type Rules, readRules } from "./rules.ts";
import { type Simulation, simulate } from "./simulate.ts";
import { asOf, type RunwayMonth, runway, type Trajectory, trajectory } from "./trajectory.ts";

// One question, one answer: the parameters go in, every figure of the page
// comes out. An input that cannot be used is named, and what depends on it is
// null rather than a guess (rule 26).

export type Warning = "costUnknown" | "paidInUnknown" | "membershipUnknown";
export type Answer = {
  now: Month;
  problems: Problem[];
  /** The rules no installed plugin gives: their taxes and pensions count as none. */
  missing: Missing[];
  warnings: Warning[];
  /** As used: a setting left empty shows what the household's own months say. */
  parameters: Parameters;
  /** Shown beside the parameter, never projected. */
  growth: Growth | null;
  instance: Pick<Instance, "baseCurrency" | "currencyExponent" | "numberLocale">;
  /** The state pension's own assumptions, in the country pack's words. */
  assumptions: Rules["assumptions"];
  simulation: Simulation | null;
  kpis: Kpis | null;
  trajectory: Trajectory | null;
  runway: RunwayMonth[] | null;
  /** Work ends today: the fixed spending alone, no state pension, the fund redeemed as the rules allow. Null when none is marked fixed. */
  withoutIncome: Pick<Simulation, "depleted"> | null;
};
export type Kpis = {
  netWorth: Money | null;
  investable: Money;
  progress: number;
  progressYearAgo: number | null;
  reached: Month | null;
  reachedYearAgo: Month | null;
  /** What the withdrawal rate gives a month, after the tax on the gains so far. */
  withdrawal: Money;
};
/** How far the assets are followed without income while the simulation has no end: forty years. */
const DEFAULT_HORIZON = 480;

/** What a usual month shows, never below nothing. */
const level = (values: readonly number[]) => Math.max(0, currentLevel(values) ?? 0);

type Api = Pick<HostApi, "config" | "contracts" | "clock" | "instance">;

/** The simulation of one life: `workEnds`, what a month costs and what comes in are the caller's. */
async function live(
  api: Api,
  household: Household,
  parameters: Parameters,
  life: { workEnds: Month; end: Month; spending: number; otherIncome: number; statePension: boolean },
) {
  const { now } = household;
  const { workEnds, end } = life;
  const { rules, missing } = await readRules(api, parameters, { now, workEnds, end });
  const plan = planFund(rules.fund?.windows ?? [], parameters, { now, workEnds, end });
  const { fundSince } = parameters;
  const simulation = simulate({
    now,
    end,
    workEnds,
    pools: household.pools,
    monthlySavings: parameters.monthlySavings ?? 0,
    fundContribution: parameters.fundContribution + rules.employerContribution / 12,
    spending: life.spending,
    instalments: household.instalments,
    otherIncome: life.otherIncome,
    pension: life.statePension ? rules.pension : [],
    expenseGrowth: parameters.expenseGrowth,
    inflation: parameters.inflation,
    investmentReturn: parameters.investmentReturn,
    fundReturn: parameters.fundReturn,
    gainsTax: rules.gainsTax,
    fundReturnsTax: rules.fund?.returnsTax ?? 0,
    payoutTax(month) {
      const rates = rules.fund?.payoutTax ?? [];
      const years = fundSince ? Math.floor(monthsBetween(fundSince, month) / 12) : 0;
      return rates[Math.min(Math.max(0, years), rates.length - 1)] ?? 0;
    },
    fundPlan: life.statePension ? plan : { ...plan, payout: null },
  });
  return { simulation, rules, missing };
}

export async function answer(api: Api, query: Query): Promise<Answer> {
  const { parameters: given, problems } = readParameters(api.config, query, api.clock.month());
  const household = await readHousehold(api, given.loansInExpenses);
  if (household.outgoings.length === 0) problems.push({ input: "expenses", reason: "missing" });
  if (household.investable.length === 0) problems.push({ input: "assets", reason: "missing" });

  const { balance, outgoings, pools } = household;
  const parameters: Parameters = {
    ...given,
    monthlySavings: given.monthlySavings ?? roundMinor(currentLevel(balance.map(({ saved }) => saved)) ?? 0),
    incomeAfterWork: given.incomeAfterWork ?? roundMinor(level(balance.map(({ lasting }) => lasting))),
  };
  const { baseCurrency, currencyExponent, numberLocale } = api.instance;
  const result: Answer = {
    now: household.now,
    problems,
    missing: missingRules(api),
    warnings: [
      ...(household.costUnknown ? (["costUnknown"] as const) : []),
      ...(household.paidInUnknown ? (["paidInUnknown"] as const) : []),
      ...(pools.fund > 0 && !given.fundSince ? (["membershipUnknown"] as const) : []),
    ],
    parameters,
    growth: observedGrowth(outgoings.map(({ month, total }) => ({ month, value: total }))),
    instance: { baseCurrency, currencyExponent, numberLocale },
    assumptions: [],
    simulation: null,
    kpis: null,
    trajectory: null,
    runway: null,
    withoutIncome: null,
  };
  if (!problems.every(blocksSimulationOnly)) return result;

  const { workEnds, simulationEnds } = parameters;
  if (problems.length === 0 && workEnds && simulationEnds) {
    const { simulation, rules, missing } = await live(api, household, parameters, {
      workEnds,
      end: simulationEnds,
      // The instalments are apart: they end, and do not grow.
      spending: level(outgoings.map(({ total, loans }) => total - loans)),
      otherIncome: parameters.incomeAfterWork ?? 0,
      statePension: true,
    });
    Object.assign(result, { simulation, missing, assumptions: rules.assumptions });
  }
  Object.assign(result, await figures(api, household, given, parameters, problems));
  return result;
}

/** What does not depend on when work ends. */
async function figures(
  api: Api,
  household: Household,
  given: Parameters,
  parameters: Parameters,
  problems: readonly Problem[],
): Promise<Pick<Answer, "kpis" | "trajectory" | "runway" | "withoutIncome">> {
  const { now, outgoings, pools } = household;
  const endKnown = parameters.simulationEnds && !problems.some(({ input }) => input === "simulationEnds");
  const end = endKnown && parameters.simulationEnds ? parameters.simulationEnds : addMonths(now, DEFAULT_HORIZON);
  const { simulation, rules } = await live(
    api,
    household,
    { ...parameters, redemption: true, earlyIncome: false },
    {
      workEnds: now,
      end,
      spending: level(outgoings.map(({ fixed, loans }) => fixed - loans)),
      otherIncome: 0,
      statePension: false,
    },
  );
  const current = trajectory(household, given);
  const before = trajectory(asOf(household, addMonths(now, -12)), given);
  const investable = household.investable.at(-1)?.value ?? 0;
  const tax = Math.max(0, pools.investments - pools.cost) * (rules.gainsTax.get(Number(now.slice(0, 4))) ?? 0);
  return {
    trajectory: current,
    runway: runway(household),
    withoutIncome: level(outgoings.map(({ fixed }) => fixed)) > 0 ? { depleted: simulation.depleted } : null,
    kpis: current && {
      netWorth: household.netWorth,
      investable,
      progress: current.progress,
      progressYearAgo: before?.progress ?? null,
      reached: current.reached,
      reachedYearAgo: before?.reached ?? null,
      withdrawal: roundMinor((parameters.withdrawalRate * (investable - tax)) / 12),
    },
  };
}
