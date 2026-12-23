import {
  addMonths,
  type CapitalGainsTax,
  type IncomeTax,
  type Money,
  type Month,
  type PayoutWindow,
  type PensionFundRules,
  type SingleClient,
  type StatePension,
  type StatePensionEstimate,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import type { Parameters } from "./parameters.ts";

// The country pack's answers, asked for before the simulation starts so that
// the engine is plain arithmetic. Without a pack there are no taxes and no
// pensions, and `missing` says which.

const RULES = ["income-tax@1", "capital-gains-tax@1", "state-pension-estimate@1", "pension-fund-rules@1"] as const;
/** The gain whose tax gives a year's rate: large enough that rounding does not show. */
const SAMPLE_GAIN = 100_000_000;
/** The longest membership asked about; the rate stays put after it. */
const MAX_MEMBERSHIP = 80;

export type PensionStep = { from: Month; monthly: Money };
export type FundRules = {
  returnsTax: number;
  /** By whole years of membership. */
  payoutTax: readonly number[];
  windows: PayoutWindow[];
};
export type Rules = {
  /** The tax on a gain, by calendar year. */
  gainsTax: ReadonlyMap<number, number>;
  /** The state pension net of tax, in today's prices; each step replaces the one before. */
  pension: PensionStep[];
  employerContribution: Money;
  /** Null when the fund stays shut: no rules for it, or no date for the state pension they count from. */
  fund: FundRules | null;
  assumptions: StatePension["assumptions"];
};
export type Missing = (typeof RULES)[number] | "state-pension-settings";

const yearOf = (month: Month) => Number(month.slice(0, 4));

/** The contracts nobody provides here. */
export const missingRules = ({ contracts }: Pick<HostApi, "contracts">): Missing[] =>
  RULES.filter((id) => contracts.get(id) === null);

/** The rules for a life whose work ends in `workEnds`, as the parameters describe it. */
export async function readRules(
  { contracts }: Pick<HostApi, "contracts">,
  parameters: Pick<Parameters, "earliestPension" | "salaryGrowth" | "grossSalary">,
  { now, workEnds, end }: { now: Month; workEnds: Month; end: Month },
): Promise<{ rules: Rules; missing: Missing[] }> {
  const incomeTax = contracts.get("income-tax@1") as SingleClient<IncomeTax> | null;
  const gains = contracts.get("capital-gains-tax@1") as SingleClient<CapitalGainsTax> | null;
  const state = contracts.get("state-pension-estimate@1") as SingleClient<StatePensionEstimate> | null;
  const fund = contracts.get("pension-fund-rules@1") as SingleClient<PensionFundRules> | null;
  const missing = missingRules({ contracts });

  const years = Array.from({ length: yearOf(end) - yearOf(now) + 1 }, (_, i) => yearOf(now) + i);
  const [taxes, estimate, returnsTax, payoutTax, employerContribution] = await Promise.all([
    Promise.all(years.map((year) => gains?.tax({ year, gain: SAMPLE_GAIN, category: "equity" }) ?? 0)),
    state?.estimate({
      workEnds,
      salaryGrowth: parameters.salaryGrowth,
      asOf: now,
      claim: parameters.earliestPension ? "earliest" : "standard",
    }) ?? null,
    fund?.returnsTax(undefined) ?? 0,
    fund
      ? Promise.all(
          Array.from({ length: MAX_MEMBERSHIP + 1 }, (_, yearsOfMembership) => fund.payoutTax({ yearsOfMembership })),
        )
      : [],
    fund?.employerContribution({ annualGrossSalary: parameters.grossSalary }) ?? 0,
  ]);
  if (state && !estimate) missing.push("state-pension-settings");

  const payments = estimate?.payments ?? [];
  const [pension, windows] = await Promise.all([
    Promise.all(
      payments.map(async ({ from, annualGross }) => {
        const taxed = await incomeTax?.annual({ year: yearOf(from), kind: "pension", gross: annualGross });
        return { from, monthly: (taxed?.net ?? annualGross) / 12 };
      }),
    ),
    // Whoever is simulated stops working and does not start again.
    payments[0] && fund
      ? fund.payoutWindows({ workEnds, statePensionFrom: payments[0].from, mode: "unemployed" })
      : null,
  ]);
  return {
    rules: {
      gainsTax: new Map(years.map((year, i) => [year, (taxes[i] ?? 0) / SAMPLE_GAIN])),
      pension,
      employerContribution,
      fund: windows && { returnsTax, payoutTax, windows },
      assumptions: estimate?.assumptions ?? [],
    },
    missing,
  };
}

export type Payout = { from: Month; to: Month; share: number };
export type FundPlan = { redemptions: { month: Month; share: number }[]; payout: Payout | null };

/**
 * When the fund pays, as the user chose. No window starts before the month
 * after work ends, or the first month simulated (rule 26): one that opened
 * earlier cannot pay in the past. Early income whose time is over leaves the
 * fund to retirement.
 */
export function planFund(
  windows: readonly PayoutWindow[],
  { earlyIncome, redemption }: Pick<Parameters, "earlyIncome" | "redemption">,
  { now, workEnds, end }: { now: Month; workEnds: Month; end: Month },
): FundPlan {
  const first = addMonths(workEnds > now ? workEnds : now, 1);
  const clamp = (month: Month) => (month > first ? month : first);
  const staged = (kind: PayoutWindow["kind"]): Payout | null => {
    const window = windows.find((w) => w.kind === kind);
    if (!window) return null;
    const closes = window.months === null ? end : addMonths(window.from, window.months - 1);
    const payout = { from: clamp(window.from), to: closes, share: window.share };
    return payout.from <= payout.to ? payout : null;
  };
  const payout = (earlyIncome ? staged("early-income") : null) ?? staged("at-retirement");
  return {
    payout,
    redemptions: redemption
      ? windows
          .filter(({ kind }) => kind === "redemption")
          .map(({ from, share }) => ({ month: clamp(from), share }))
          // Once the fund pays an income, it is committed to it.
          .filter(({ month }) => payout === null || month < payout.from)
      : [],
  };
}
