import {
  type AssetAccount,
  addMonths,
  type IncomeSource,
  type Liability,
  type Month,
  type MonthRange,
  type MonthStatus,
  monthsInRange,
} from "@tansuhq/contracts";
import { createHarness, type HarnessOptions } from "@tansuhq/sdk/testing";
import plugin from "../src/index.ts";

/** The harness's clock says 2030-01, so the last complete month is 2029-12. */
export const NOW = "2030-01";
export const viewer = { id: 3, role: "viewer" } as const;

/** `count` months that end in `last`, ascending. */
export const monthsTo = (last: Month, count: number): Month[] =>
  Array.from({ length: count }, (_, i) => addMonths(last, i - count + 1));

export type Invented = {
  /** Spending by month; `fixed` is all of it unless given. */
  expenses?: { month: Month; total: number; fixed?: number }[];
  /** Income by month and source. */
  income?: { month: Month; bySource: Record<string, number> }[];
  sources?: Record<string, IncomeSource["kind"]>;
  accounts?: AssetAccount[];
  debts?: Liability[];
};

export const account = (
  id: string,
  accountClass: AssetAccount["class"],
  balance: number,
  more: { costBasis?: number; liquid?: boolean; months?: Month[] } = {},
): AssetAccount => ({
  id,
  name: id,
  class: accountClass,
  liquid: more.liquid ?? (accountClass === "cash" || accountClass === "investments"),
  series: (more.months ?? monthsTo(NOW, 24)).map((month) => ({
    month,
    balance,
    carried: false,
    ...(more.costBasis === undefined ? {} : { costBasis: more.costBasis }),
  })),
});

export const loan = (kind: Liability["kind"], months: Month[], payment: number, balance = 100_000): Liability => ({
  id: kind,
  name: kind,
  kind,
  schedule: months.map((month) => ({ month, balance, payment, interest: 0, projected: month > NOW })),
});

const within = <T extends { month: Month }>(rows: readonly T[], { from, to }: MonthRange) =>
  rows.filter(({ month }) => month >= from && month <= to);

/** The five contracts the plugin requires, over one invented household. */
export function household({
  expenses = monthsTo("2029-12", 24).map((month) => ({ month, total: 100_000 })),
  income = monthsTo("2029-12", 24).map((month) => ({ month, bySource: { salary: 250_000 } })),
  sources = { salary: "work" },
  accounts = [account("bank", "cash", 1_000_000), account("fund", "investments", 9_000_000, { costBasis: 9_000_000 })],
  debts = [],
}: Invented = {}): NonNullable<HarnessOptions["providers"]> {
  const status = (month: Month, known: boolean): MonthStatus =>
    month >= NOW ? "partial" : known ? "complete" : "none";
  return {
    "monthly-expenses@1": {
      series: (range: MonthRange) =>
        [...monthsInRange(range)].map((month) => {
          const row = expenses.find((entry) => entry.month === month);
          const total = row?.total ?? 0;
          return { month, status: status(month, row !== undefined), total, fixed: row?.fixed ?? total, byCategory: [] };
        }),
    },
    "monthly-income@1": {
      series: (range: MonthRange) =>
        [...monthsInRange(range)].map((month) => {
          const row = income.find((entry) => entry.month === month);
          const bySource = Object.entries(row?.bySource ?? {}).map(([sourceId, amount]) => ({ sourceId, amount }));
          const total = bySource.reduce((sum, { amount }) => sum + amount, 0);
          return { month, status: status(month, row !== undefined), total, bySource };
        }),
      sources: () => Object.entries(sources).map(([id, kind]) => ({ id, name: id, kind })),
    },
    "net-worth-series@1": {
      series: () => [{ month: NOW, assets: 12_000_000, liabilities: 0, netWorth: 12_000_000, byClass: [] }],
    },
    "asset-balances@1": {
      accounts: (range: MonthRange) =>
        accounts
          .map((entry) => ({ ...entry, series: within(entry.series, range) }))
          .filter(({ series }) => series.length > 0),
    },
    "liabilities@1": {
      list: (range: MonthRange) =>
        debts
          .map((entry) => ({ ...entry, schedule: within(entry.schedule, range) }))
          .filter(({ schedule }) => schedule.length > 0),
    },
  } as unknown as NonNullable<HarnessOptions["providers"]>;
}

/**
 * An invented country: 20% on pensions, a quarter of a gain, 10% on the
 * fund's returns and 12% on what it pays. Its pension starts in 2040, or two
 * years sooner on the early claim.
 */
export const RULES = {
  "income-tax@1": {
    bands: () => [{ upTo: null, rate: 0.2 }],
    annual: ({ gross }: { gross: number }) => ({
      tax: gross * 0.2,
      net: gross * 0.8,
      breakdown: [{ label: "test:tax", amount: gross * 0.2 }],
    }),
  },
  "capital-gains-tax@1": { tax: ({ gain }: { gain: number }) => Math.max(0, gain) * 0.25 },
  "state-pension-estimate@1": {
    estimate: ({ claim }: { claim: string }) => ({
      payments: [
        ...(claim === "earliest" ? [{ from: "2038-01", annualGross: 900_000, label: "test:early" }] : []),
        { from: "2040-01", annualGross: 1_200_000, label: "test:whole" },
      ],
      assumptions: [{ label: "test:assumption", value: "42" }],
    }),
  },
  "pension-fund-rules@1": {
    returnsTax: () => 0.1,
    employerContribution: ({ annualGrossSalary }: { annualGrossSalary: number }) =>
      Math.round(annualGrossSalary * 0.06),
    payoutWindows: ({ workEnds, statePensionFrom }: { workEnds: Month; statePensionFrom: Month }) => [
      { kind: "redemption", from: addMonths(workEnds, 12), months: null, share: 0.5 },
      { kind: "early-income", from: addMonths(statePensionFrom, -60), months: 60, share: 1 },
      { kind: "at-retirement", from: statePensionFrom, months: null, share: 1 },
    ],
    payoutTax: ({ yearsOfMembership }: { yearsOfMembership: number }) => (yearsOfMembership < 20 ? 0.12 : 0.06),
  },
} as unknown as NonNullable<HarnessOptions["providers"]>;

/** The least the simulation needs. */
export const DATES = { workEnds: "2030-12", simulationEnds: "2060-12" };

export const start = (
  config: Record<string, unknown> = DATES,
  providers: NonNullable<HarnessOptions["providers"]> = { ...household(), ...RULES },
) => createHarness({ dir: new URL("..", import.meta.url).pathname, plugin, config, providers });

/** What the route answers, as the page reads it. */
export async function ask<T>(
  config?: Record<string, unknown>,
  providers?: NonNullable<HarnessOptions["providers"]>,
  query: Record<string, string> = {},
): Promise<T> {
  const harness = await start(config, providers);
  const response = await harness.request(`/simulation?${new URLSearchParams(query)}`, { user: viewer });
  if (response.status !== 200) throw new Error(`${response.status}: ${await response.text()}`);
  const body = (await response.json()) as T;
  harness.close();
  return body;
}
