import {
  addMonths,
  type ContractImplementation,
  type Month,
  monthsBetween,
  type PayoutWindow,
  type PensionFundRules,
  roundMinor,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";

// Complementary pensions, D.Lgs. 252/2005 (docs/rules.md).

/** Severance pay (TFR): a salary over 13.5, less the 0.5% that goes to INPS (art. 2120 c.c., L. 297/1982). */
const SEVERANCE = 0.0691;
/** Art. 17: the yearly tax on what the fund earns. */
const RETURNS_TAX = 0.2;
/** Art. 11 par. 6: 15%, less 0.30 points for each year of membership past the fifteenth, down to 9%. */
const payoutTax = (membership: number) => Math.max(0.09, 0.15 - 0.003 * Math.max(0, Math.floor(membership) - 15));

const later = (a: Month, b: Month) => (a > b ? a : b);

/**
 * Early income (RITA, art. 11 par. 4) opens five years before the state
 * pension, or ten after two years without work. Redemption (art. 14 par. 2)
 * gives half the fund after one year without work and the rest after four.
 */
export function payoutWindows(workEnds: Month, pension: Month, unemployed: boolean): PayoutWindow[] {
  const near = later(workEnds, addMonths(pension, -60));
  const far = later(addMonths(workEnds, 24), addMonths(pension, -120));
  const early = unemployed && far < near ? far : near;
  const redemptions = unemployed
    ? ([
        [12, 0.5],
        [48, 1],
      ] as const)
    : [];
  const windows: PayoutWindow[] = [
    { kind: "early-income", from: early, months: monthsBetween(early, pension), share: 1 },
    ...redemptions.map(
      ([wait, share]): PayoutWindow => ({ kind: "redemption", from: addMonths(workEnds, wait), months: null, share }),
    ),
  ];
  return [
    // Both routes end where the state pension begins.
    ...windows.filter(({ from }) => from < pension),
    { kind: "at-retirement" as const, from: later(workEnds, pension), months: null, share: 1 },
  ].sort((a, b) => a.from.localeCompare(b.from));
}

/** Provides `pension-fund-rules@1`. */
export function providePensionFund(api: Pick<HostApi, "provide">): void {
  const implementation: ContractImplementation<PensionFundRules> = {
    returnsTax: () => RETURNS_TAX,
    employerContribution: ({ annualGrossSalary }) => roundMinor(annualGrossSalary * SEVERANCE),
    payoutWindows: ({ workEnds, statePensionFrom, mode }) =>
      payoutWindows(workEnds, statePensionFrom, mode === "unemployed"),
    payoutTax: ({ yearsOfMembership }) => payoutTax(yearsOfMembership),
  };
  api.provide("pension-fund-rules@1", implementation);
}
