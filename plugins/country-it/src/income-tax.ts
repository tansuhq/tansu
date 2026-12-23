import {
  type ContractImplementation,
  type IncomeTax,
  type Money,
  roundMinor,
  type TaxBand,
  type TaxedIncomeKind,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { euro } from "./euro.ts";
import { readSurtax } from "./surtax.ts";

// IRPEF on one kind of income, for a person with no other income, no
// dependants and a whole year of work or pension (docs/rules.md).

const scale = (middle: number): TaxBand[] => [
  { upTo: euro(28_000), rate: 0.23 },
  { upTo: euro(50_000), rate: middle },
  { upTo: null, rate: 0.43 },
];
/** Art. 11 TUIR, by the first year each scale applies to. L. 199/2025 cut the middle rate from 35% to 33%. */
const SCALES: readonly { year: number; bands: TaxBand[] }[] = [
  { year: 2025, bands: scale(0.35) },
  { year: 2026, bands: scale(0.33) },
];
const FIRST_YEAR = 2025;
export const LATEST_YEAR = 2026;
const scaleOf = (year: number) => (SCALES.findLast((known) => known.year <= year) ?? SCALES[0])?.bands as TaxBand[];

/** Each slice of the income at its own band's rate, unrounded. The open top band has no end (rule 27). */
export function progressive(income: Money, bands: readonly TaxBand[]): number {
  let tax = 0;
  let floor = 0;
  for (const { upTo, rate } of bands) {
    if (income <= floor) break;
    tax += ((upTo === null ? income : Math.min(income, upTo)) - floor) * rate;
    floor = upTo ?? floor;
  }
  return tax;
}

type Deduction = {
  /** Whole up to `flat[0]`, then falling to `middle` at 28,000 and from there to zero at 50,000. */
  flat: [upTo: number, amount: number];
  middle: number;
  /** A fixed amount over the first figure and up to the second. */
  extra: [over: number, upTo: number, amount: number];
};
/** Art. 13 TUIR: paragraphs 1 and 1.1 (employment), 3 and 3-bis (pension), 5 and 5-ter (self-employment). */
const DEDUCTIONS: Record<TaxedIncomeKind, Deduction & { slope: number }> = {
  employment: { flat: [15_000, 1_955], middle: 1_910, slope: 1_190, extra: [25_000, 35_000, 65] },
  pension: { flat: [8_500, 1_955], middle: 700, slope: 1_255, extra: [25_000, 29_000, 50] },
  "self-employment": { flat: [5_500, 1_265], middle: 500, slope: 765, extra: [11_000, 17_000, 50] },
};

/** L. 207/2024, art. 1 par. 6: a further deduction on employment income between 20,000 and 40,000 euro. */
const further = (income: number) =>
  income <= 20_000 || income > 40_000 ? 0 : income <= 32_000 ? 1_000 : (1_000 * (40_000 - income)) / 8_000;

/** What the kind of income takes off the national tax, in euro, on an income in euro. */
export function deduction(income: number, kind: TaxedIncomeKind): number {
  const { flat, middle, slope, extra } = DEDUCTIONS[kind];
  const base =
    income <= flat[0]
      ? flat[1]
      : income <= 28_000
        ? middle + (slope * (28_000 - income)) / (28_000 - flat[0])
        : income <= 50_000
          ? (middle * (50_000 - income)) / 22_000
          : 0;
  const bonus = income > extra[0] && income <= extra[1] ? extra[2] : 0;
  return base + bonus + (kind === "employment" ? further(income) : 0);
}

/** Provides `income-tax@1`: the national tax, its deduction, and the surtaxes the settings hold. */
export function provideIncomeTax(api: Pick<HostApi, "provide" | "config" | "instance">): void {
  const surtax = (field: "regional" | "municipal", gross: Money, due: boolean) => {
    const bands = readSurtax(api.config[`${field}Surtax`]);
    // A zero with its reason, never another place's rate.
    if (bands === null) return { label: `country-it:tax.${field}Unset`, amount: 0 };
    if (bands === "invalid") return { label: `country-it:tax.${field}Invalid`, amount: 0 };
    // Neither surtax is due by who owes no national tax (D.Lgs. 446/1997 art. 50, D.Lgs. 360/1998 art. 1).
    return { label: `country-it:tax.${field}`, amount: due ? roundMinor(progressive(gross, bands)) : 0 };
  };
  const implementation: ContractImplementation<IncomeTax> = {
    bands: ({ year }) => scaleOf(year),
    annual({ year, kind, gross }) {
      const national = roundMinor(progressive(gross, scaleOf(year)));
      // A deduction takes the tax to zero, never below.
      const off = Math.min(national, euro(deduction(gross / 100, kind)));
      const due = national > off;
      const breakdown = [
        { label: "country-it:tax.national", amount: national },
        { label: "country-it:tax.deduction", amount: 0 - off },
        surtax("regional", gross, due),
        surtax("municipal", gross, due),
        ...(year > LATEST_YEAR ? [{ label: "country-it:tax.latestRules", amount: 0 }] : []),
        ...(year < FIRST_YEAR ? [{ label: "country-it:tax.earliestRules", amount: 0 }] : []),
        ...(api.instance.baseCurrency === "EUR" ? [] : [{ label: "country-it:tax.notEuro", amount: 0 }]),
      ];
      const tax = breakdown.reduce((sum, { amount }) => sum + amount, 0);
      return { tax, net: gross - tax, breakdown };
    },
  };
  api.provide("income-tax@1", implementation);
}
