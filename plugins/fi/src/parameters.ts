import { addMonths, type Money, type Month, MonthSchema } from "@tansuhq/contracts";

// What the user assumes: the settings, with the page's sliders on top. The
// sliders arrive as a query and are never stored.

/** The longest simulation: a hundred years. */
export const MAX_MONTHS = 1200;

export const RATES = {
  withdrawalRate: { min: 0.005, max: 0.2, fallback: 0.04 },
  expenseGrowth: { min: -0.05, max: 0.2, fallback: 0.02 },
  inflation: { min: -0.05, max: 0.2, fallback: 0.02 },
  investmentReturn: { min: -0.1, max: 0.2, fallback: 0.05 },
  fundReturn: { min: -0.1, max: 0.2, fallback: 0.03 },
  salaryGrowth: { min: -0.1, max: 0.2, fallback: 0 },
} as const;
/** With `observed`, what the household's own data says stands in for an empty setting. */
export const AMOUNTS = {
  monthlySavings: { min: Number.MIN_SAFE_INTEGER, observed: true },
  incomeAfterWork: { min: 0, observed: true },
  fundContribution: { min: 0, observed: false },
  grossSalary: { min: 0, observed: false },
} as const;
export const MONTHS = ["workEnds", "simulationEnds"] as const;
/** What a flag is when it is unset or unusable: the redemption never happens by mistake (rule 26). */
export const FLAGS = { earlyIncome: true, redemption: false, earliestPension: false, loansInExpenses: true } as const;

type Rate = keyof typeof RATES;
type Amount = keyof typeof AMOUNTS;
type Flag = keyof typeof FLAGS;
export type Parameters = Record<Rate, number> &
  Record<Flag, boolean> & {
    monthlySavings: Money | null;
    incomeAfterWork: Money | null;
    fundContribution: Money;
    grossSalary: Money;
    /** Null while unusable: then `problems` says so. */
    workEnds: Month | null;
    simulationEnds: Month | null;
    fundSince: Month | null;
  };

export type Problem = {
  input: Rate | Amount | (typeof MONTHS)[number] | "fundSince" | "expenses" | "assets";
  reason: "missing" | "invalid" | "past" | "far";
};

/** A request's query, as Hono reads it. */
export type Query = Readonly<Record<string, string | undefined>>;

const NAMES = [...Object.keys(RATES), ...Object.keys(AMOUNTS), ...MONTHS, "fundSince", ...Object.keys(FLAGS)];

/** The query's values in the settings' own types; what does not read stays text and is refused below. */
function overrides(query: Query): Record<string, unknown> {
  const parse = (name: string, text: string) => {
    if (name in FLAGS) return text === "true" ? true : text === "false" ? false : text;
    if (name in RATES || name in AMOUNTS) return text.trim() === "" ? text : Number(text);
    return text;
  };
  return Object.fromEntries(
    NAMES.flatMap((name) => {
      const text = query[name];
      return text === undefined ? [] : [[name, parse(name, text)]];
    }),
  );
}

/** The parameters to compute with, and every one that cannot be used, by name. */
export function readParameters(
  config: Readonly<Record<string, unknown>>,
  query: Query,
  now: Month,
): { parameters: Parameters; problems: Problem[] } {
  const given: Record<string, unknown> = { ...config, ...overrides(query) };
  const problems: Problem[] = [];
  const refuse = (input: Problem["input"], reason: Problem["reason"]) => problems.push({ input, reason });
  const month = (name: "workEnds" | "simulationEnds" | "fundSince"): Month | null => {
    const value = given[name];
    if (value === undefined || value === "") return null;
    if (MonthSchema.safeParse(value).success) return value as Month;
    refuse(name, "invalid");
    return null;
  };

  const rates = Object.entries(RATES).map(([name, { min, max, fallback }]) => {
    const value = given[name] ?? fallback;
    if (typeof value === "number" && value >= min && value <= max) return [name, value];
    refuse(name as Rate, "invalid");
    return [name, fallback];
  });
  const amounts = Object.entries(AMOUNTS).map(([name, { min, observed }]) => {
    const value = given[name];
    const empty = observed ? null : 0;
    if (value === undefined) return [name, empty];
    if (Number.isSafeInteger(value) && (value as number) >= min) return [name, value];
    refuse(name as Amount, "invalid");
    return [name, empty];
  });
  const flags = Object.entries(FLAGS).map(([name, fallback]) => [
    name,
    typeof given[name] === "boolean" ? given[name] : fallback,
  ]);

  const [workEnds, simulationEnds, fundSince] = [month("workEnds"), month("simulationEnds"), month("fundSince")];
  for (const name of MONTHS)
    if (!problems.some(({ input }) => input === name) && !(name === "workEnds" ? workEnds : simulationEnds))
      refuse(name, "missing");
  if (simulationEnds && simulationEnds <= now) refuse("simulationEnds", "past");
  if (simulationEnds && simulationEnds > addMonths(now, MAX_MONTHS)) refuse("simulationEnds", "far");

  return {
    parameters: {
      ...Object.fromEntries([...rates, ...amounts, ...flags]),
      workEnds,
      simulationEnds,
      fundSince,
    } as Parameters,
    problems,
  };
}

/** What only the simulation needs: the other figures do without. */
export const blocksSimulationOnly = ({ input }: Problem): boolean => input === "workEnds" || input === "simulationEnds";
