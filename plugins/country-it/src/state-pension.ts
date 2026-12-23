import {
  addMonths,
  type ContractImplementation,
  type Money,
  type Month,
  monthsBetween,
  roundMinor,
  type StatePension,
  type StatePensionEstimate,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { euro } from "./euro.ts";
import { adjustmentMonths, coefficient } from "./pension-schedule.ts";

// The INPS pension of an employee whose first contribution is after 1995:
// contributions, revalued, times a coefficient of age. Amounts are in
// today's prices. docs/rules.md has the rules, the sources and what is left
// out; a career that began before 1996, or a self-employed one, is another
// model.

/** What an employee's pay adds to the contributions (L. 335/1995 art. 1 par. 10). */
const CONTRIBUTION_RATE = 0.33;
/** The pay contributions stop at, for who started after 1995 (2026, INPS circular 6/2026). */
const SALARY_CEILING = euro(122_295);
const WEEKS = 52;
const OLD_AGE = 67 * 12;
/** The early route: age, years of contributions, and the months to wait after both (D.L. 201/2011 art. 24 par. 11). */
const EARLY_AGE = 64 * 12;
const EARLY_YEARS = 20;
const EARLY_WAIT = 3;
const INSTALMENTS = 13;
/** 2026, a month (INPS circular 153/2025). */
const SOCIAL_ALLOWANCE = euro(546.24);
const MINIMUM_PENSION = euro(611.85);
/** The early pension must reach this many social allowances, and until old age pays at most this many minimum pensions. */
const earlyFloor = (year: number) => (year < 2030 ? 3 : 3.2) * SOCIAL_ALLOWANCE * INSTALMENTS;
const EARLY_CAP = 5 * MINIMUM_PENSION * INSTALMENTS;

export type Person = {
  birthMonth: Month;
  /** The contributions INPS certifies at the end of `contributionsAt`. */
  contributions: Money;
  contributionsAt: Month;
  weeks: number;
  yearlySalary: Money;
  /** Every other pension, a year, gross: they start at the old-age date. */
  otherPensions: Money;
  /** What the contributions earn a year above prices. */
  revaluation: number;
};

const REQUIRED = ["birthMonth", "contributions", "contributionsAt", "weeks", "yearlySalary"] as const;

/** The person the settings describe, or null while a field the estimate needs is empty. */
export function readPerson(config: Readonly<Record<string, unknown>>): Person | null {
  if (REQUIRED.some((field) => config[field] === undefined || config[field] === "")) return null;
  return { otherPensions: 0, revaluation: 0.005, ...config } as Person;
}

const yearOf = (month: Month) => Number(month.slice(0, 4));

/** The first month paid on a route: the age needed depends on the year it is reached in, and so on itself. */
function firstMonth(birth: Month, age: number, wait: number): Month {
  let reached = addMonths(birth, age);
  // The adjustment only grows, so this settles: a later year asks for no less.
  for (let previous = ""; previous !== reached; ) {
    previous = reached;
    reached = addMonths(birth, age + adjustmentMonths(yearOf(reached)));
  }
  return addMonths(reached, wait + 1);
}

/** The contributions and weeks at a pension that starts in `from`, for who works to the end of `workEnds`. */
function accrue(person: Person, workEnds: Month, from: Month, salaryGrowth: number) {
  const anchor = yearOf(person.contributionsAt);
  // Each year's contributions are revalued up to the year before the pension.
  const revalued = (year: number) => (1 + person.revaluation) ** Math.max(0, yearOf(from) - 1 - year);
  const last = workEnds < from ? workEnds : addMonths(from, -1);
  let total = person.contributions * revalued(anchor);
  let weeks = person.weeks;
  for (let year = anchor; year <= yearOf(last); year++) {
    const start = year === anchor ? addMonths(person.contributionsAt, 1) : `${year}-01`;
    const months = monthsBetween(start, year === yearOf(last) ? last : `${year}-12`) + 1;
    if (months <= 0) continue;
    // INPS counts a part of a year in whole weeks.
    const worked = Math.round((months * WEEKS) / 12);
    const salary = Math.min(SALARY_CEILING, person.yearlySalary * (1 + salaryGrowth) ** (year - anchor));
    total += CONTRIBUTION_RATE * salary * (worked / WEEKS) * revalued(year);
    weeks += worked;
  }
  const rate = coefficient(monthsBetween(person.birthMonth, from), yearOf(from));
  return { years: weeks / WEEKS, rate, annual: total * rate };
}

type Ask = { workEnds: Month; salaryGrowth: number; asOf: Month; claim: "earliest" | "standard" };
const percent = (value: number) => `${(value * 100).toFixed(3)}%`;
const years = (value: number) => value.toFixed(1);

/** The estimate for one person: the old-age pension, or the early one when it is asked for and open. */
export function estimate(person: Person, { workEnds, salaryGrowth, asOf, claim }: Ask): StatePension {
  const oldAge = firstMonth(person.birthMonth, OLD_AGE, 0);
  const early = firstMonth(person.birthMonth, EARLY_AGE, EARLY_WAIT);
  const ordinary = accrue(person, workEnds, oldAge, salaryGrowth);
  const first = accrue(person, workEnds, early, salaryGrowth);
  // Lengthened as the age is, in the year both are met.
  const yearsNeeded = EARLY_YEARS + adjustmentMonths(yearOf(addMonths(early, -EARLY_WAIT - 1))) / 12;
  const closed =
    first.years < yearsNeeded
      ? { label: "country-it:pension.earlyShortYears", value: `${years(first.years)} / ${years(yearsNeeded)}` }
      : first.annual < earlyFloor(yearOf(early))
        ? { label: "country-it:pension.earlyShortAmount", value: years(first.annual / earlyFloor(yearOf(early))) }
        : null;
  const isEarly = claim === "earliest" && closed === null;
  const chosen = isEarly ? first : ordinary;
  const whole = {
    from: oldAge,
    annualGross: roundMinor(chosen.annual + person.otherPensions),
    label: "country-it:pension.oldAge",
  };
  const steps = isEarly
    ? [
        { from: early, annualGross: roundMinor(Math.min(first.annual, EARLY_CAP)), label: "country-it:pension.early" },
        whole,
      ]
    : [whole];
  // Who is past a date gets what has started by then, from next month.
  const next = addMonths(asOf, 1);
  const payments = steps
    .filter((_, i) => (steps[i + 1]?.from ?? "9999-12") > next)
    .map((step) => (step.from < next ? { ...step, from: next } : step));
  return {
    payments,
    assumptions: [
      { label: "country-it:pension.contributionYears", value: years(chosen.years) },
      { label: "country-it:pension.coefficient", value: percent(chosen.rate) },
      { label: "country-it:pension.revaluation", value: percent(person.revaluation) },
      ...(claim === "earliest" && closed ? [closed] : []),
    ],
  };
}

/** Provides `state-pension-estimate@1` for the person in the settings. */
export function provideStatePension(api: Pick<HostApi, "provide" | "config">): void {
  const implementation: ContractImplementation<StatePensionEstimate> = {
    estimate(ask) {
      const person = readPerson(api.config);
      return person && estimate(person, ask);
    },
  };
  api.provide("state-pension-estimate@1", implementation);
}
