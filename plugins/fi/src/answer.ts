import { type Month, roundMinor } from "@tansuhq/contracts";
import type { HostApi, Instance } from "@tansuhq/sdk";
import { readHousehold } from "./household.ts";
import { currentLevel, type Growth, observedGrowth } from "./level.ts";
import { type Parameters, type Problem, type Query, readParameters } from "./parameters.ts";
import { type Missing, missingRules } from "./rules.ts";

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
};

/** What a usual month shows, never below nothing. */
const level = (values: readonly number[]) => Math.max(0, currentLevel(values) ?? 0);

type Api = Pick<HostApi, "config" | "contracts" | "clock" | "instance">;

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
  };
  return result;
}
