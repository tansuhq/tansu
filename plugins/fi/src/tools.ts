import { MonthSchema, roundMinor } from "@tansuhq/contracts";
import { amountText, type HostApi } from "@tansuhq/sdk";
import { z } from "zod";
import { type Answer, answer } from "./answer.ts";
import { AMOUNTS, FLAGS, MONTHS, RATES } from "./parameters.ts";
import type { SimulatedMonth } from "./simulate.ts";

// What an AI assistant can ask (docs/plugin-api.md, MCP tools): the page's
// answer, with the page's sliders as the input. The input is made from the
// same tables that `readParameters` checks, so neither knows a parameter
// that the other does not.

/** `workEnds` is `work_ends` to a client, as in the other tools' inputs. */
const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

const ABOUT: Record<string, string> = {
  withdrawalRate: "Share of the investable assets spent in a year once independent",
  expenseGrowth: "Yearly growth of spending",
  inflation: "Yearly, for the state pension",
  investmentReturn: "Yearly return of the investments",
  fundReturn: "Yearly return of the pension fund",
  salaryGrowth: "Yearly growth of the gross salary, for the state pension",
  monthlySavings: "What a month of work leaves to invest",
  incomeAfterWork: "Monthly income that goes on after work",
  fundContribution: "Paid into the pension fund every month of work",
  grossSalary: "Yearly gross salary",
  workEnds: "Last month of work, YYYY-MM",
  simulationEnds: "Last month simulated, YYYY-MM",
  earlyIncome: "Take the pension fund as an income before the state pension",
  redemption: "Take money out of the pension fund for having stopped work",
  earliestPension: "Claim the state pension as early as possible",
  loansInExpenses: "The recorded expenses include the loans' instalments",
  fundSince: "Month of joining the pension fund, YYYY-MM",
};
const optional = (names: readonly string[], schema: (name: string) => z.ZodType) =>
  names.map((name) => [
    snake(name),
    schema(name)
      .optional()
      .describe(ABOUT[name] ?? name),
  ]);
const RATE_NAMES = Object.keys(RATES);
const AMOUNT_NAMES = Object.keys(AMOUNTS);
const MONTH_NAMES = [...MONTHS, "fundSince"];
const FLAG_NAMES = Object.keys(FLAGS);
const PARAMETERS = [...RATE_NAMES, ...AMOUNT_NAMES, ...MONTH_NAMES, ...FLAG_NAMES];

const Input = z.strictObject({
  ...(Object.fromEntries([
    ...optional(RATE_NAMES, (name) => {
      const { min, max } = RATES[name as keyof typeof RATES];
      return z.number().min(min).max(max);
    }),
    ...optional(AMOUNT_NAMES, (name) => {
      const { min } = AMOUNTS[name as keyof typeof AMOUNTS];
      return min === 0 ? z.number().min(0) : z.number();
    }),
    ...optional(MONTH_NAMES, () => MonthSchema),
    ...optional(FLAG_NAMES, () => z.boolean()),
  ]) as Record<string, z.ZodOptional<z.ZodType<number | string | boolean>>>),
  by_year: z.boolean().default(false).describe("Also the assets at the end of each simulated year"),
});

export function projectionTool(
  api: Pick<HostApi, "config" | "contracts" | "clock" | "instance" | "mcpTool"> & Parameters<typeof answer>[0],
): void {
  api.mcpTool({
    name: "projection",
    description:
      "The financial independence projection, with the figures of the Independence page. progress is the investable assets over the target, which is a year of spending divided by the withdrawal rate; reached is the month they meet at today's pace. simulation follows the assets month by month after work ends: depleted is the month the money runs out, null when it lasts to the end. withoutIncome is the same if work ended today, on the fixed spending alone. Parameters left out come from the household's settings; those passed count for this answer only and nothing is saved. Rates are fractions: 0.04 is 4%. Amounts are nominal, in units of the currency given. problems names each input that is missing or cannot be used, and what depends on it is null. A projection from assumptions, not a forecast or advice.",
    input: Input,
    async run({ by_year, ...given }) {
      const exponent = api.instance.currencyExponent;
      const query = Object.fromEntries(
        PARAMETERS.flatMap((name) => {
          const value = (given as Record<string, unknown>)[snake(name)];
          if (value === undefined) return [];
          const minor = AMOUNT_NAMES.includes(name) ? roundMinor((value as number) * 10 ** exponent) : value;
          return [[name, String(minor)]];
        }),
      );
      return summary(await answer(api, query), exponent, by_year === true);
    },
  });
}

const rate = (value: number) => Math.round(value * 10_000) / 10_000;

function summary(result: Answer, exponent: number, byYear: boolean): Record<string, unknown> {
  const money = (minor: number | null) => (minor === null ? null : amountText(minor, exponent));
  const { kpis, simulation, parameters, runway } = result;
  const lasts = runway?.at(-1);
  const pots = ({ month, investments, cash, fund, spent }: SimulatedMonth) => ({
    ...{ month, investments: money(investments), cash: money(cash), pensionFund: money(fund), spent: money(spent) },
  });
  return {
    currency: result.instance.baseCurrency,
    month: result.now,
    problems: result.problems.map(({ input, reason }) => ({ input: snake(input), reason })),
    rulesNobodyProvides: result.missing,
    warnings: result.warnings,
    parameters: Object.fromEntries(
      Object.entries(parameters).map(([name, value]) => [
        snake(name),
        AMOUNT_NAMES.includes(name) ? money(value as number | null) : value,
      ]),
    ),
    observedExpenseGrowth: result.growth && { ...result.growth, rate: rate(result.growth.rate) },
    independence: kpis && {
      investable: money(kpis.investable),
      progress: rate(kpis.progress),
      progressYearAgo: kpis.progressYearAgo === null ? null : rate(kpis.progressYearAgo),
      reached: kpis.reached,
      reachedYearAgo: kpis.reachedYearAgo,
      monthlyWithdrawal: money(kpis.withdrawal),
    },
    /** For how many months the assets would pay today's spending, with nothing coming in and nothing growing. */
    runwayMonths: lasts
      ? {
          allSpending: lasts.total === null ? null : Math.floor(lasts.total),
          fixedSpending: lasts.fixed === null ? null : Math.floor(lasts.fixed),
        }
      : null,
    withoutIncome: result.withoutIncome,
    simulation: simulation && {
      depleted: simulation.depleted,
      pensionFundIncomeFrom: simulation.fundIncomeFrom,
      pensionFundRedemptions: simulation.redemptions,
      assumptions: result.assumptions,
      lastMonth: simulation.months.length > 0 ? pots(simulation.months.at(-1) as SimulatedMonth) : null,
      ...(byYear ? { years: simulation.months.filter(({ month }) => month.endsWith("-12")).map(pots) } : {}),
    },
  };
}
