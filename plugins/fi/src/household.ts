import {
  type AssetBalances,
  addMonths,
  type Liabilities,
  type Liability,
  type Money,
  type Month,
  type MonthlyExpenses,
  type MonthlyIncome,
  type MultiClient,
  type NetWorthSeries,
  type SingleClient,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";

// Everything the plugin knows about the household, read from the five
// contracts it requires.

/** The longest range a contract answers. */
const RANGE = 600;

export type Outgoings = {
  month: Month;
  /** Loan instalments included, wherever the user records them. */
  total: number;
  fixed: number;
  loans: number;
};
export type Pools = {
  /** What is invested, at market value, and what was paid for it. */
  investments: number;
  cost: number;
  /** What else can be spent: it earns nothing. */
  cash: number;
  /** The pension fund, and the part of it that was paid in. */
  fund: number;
  fundPaidIn: number;
};
export type Household = {
  now: Month;
  /** Complete months only, ascending. */
  outgoings: Outgoings[];
  /** Complete months with spending: what was left, and the income that does not end with work. */
  balance: { month: Month; saved: number; lasting: number }[];
  /** What can be spent or will be paid out, less what is owed on cards, by month up to now. */
  investable: { month: Month; value: number }[];
  pools: Pools;
  netWorth: Money | null;
  /** The instalments still to pay, by month. */
  instalments: ReadonlyMap<Month, number>;
  /** Balances whose cost nobody recorded, so their gain counts as none. */
  costUnknown: boolean;
  paidInUnknown: boolean;
};

const sumBy = <T>(rows: readonly T[], value: (row: T) => number) => rows.reduce((sum, row) => sum + value(row), 0);

/** A card's payments are spending already recorded, and its balance has no plan: only the rest are loans. */
const isLoan = ({ kind }: Liability) => kind !== "credit";

function byMonth(debts: readonly Liability[], field: "payment" | "balance"): Map<Month, number> {
  const out = new Map<Month, number>();
  for (const entry of debts.flatMap(({ schedule }) => schedule))
    out.set(entry.month, (out.get(entry.month) ?? 0) + entry[field]);
  return out;
}

export async function readHousehold(
  { contracts, clock }: Pick<HostApi, "contracts" | "clock">,
  loansInExpenses: boolean,
): Promise<Household> {
  const now = clock.month();
  const past = { from: addMonths(now, 1 - RANGE), to: now };
  const future = { from: addMonths(now, 1), to: addMonths(now, RANGE) };
  const debts = contracts.get("liabilities@1") as MultiClient<Liabilities>;
  const incomes = contracts.get("monthly-income@1") as SingleClient<MonthlyIncome>;
  const [expenses, income, sources, worth, owned, owed, due] = await Promise.all([
    (contracts.get("monthly-expenses@1") as SingleClient<MonthlyExpenses>).series(past),
    incomes.series(past),
    incomes.sources(undefined),
    (contracts.get("net-worth-series@1") as SingleClient<NetWorthSeries>).series({ from: now, to: now }),
    (contracts.get("asset-balances@1") as MultiClient<AssetBalances>).accounts(past),
    debts.list(past),
    debts.list(future),
  ]);

  const pastDebts = owed.flatMap(({ result }) => result);
  const paid = byMonth(pastDebts.filter(isLoan), "payment");
  const outgoings = expenses
    .filter(({ status }) => status === "complete")
    .map(({ month, total, fixed }): Outgoings => {
      const loans = paid.get(month) ?? 0;
      const apart = loansInExpenses ? 0 : loans;
      return { month, total: total + apart, fixed: fixed + apart, loans };
    });

  // Work ends, and what investments pay is already in their return.
  const lasting = new Set(sources.filter(({ kind }) => kind !== "work" && kind !== "investment").map(({ id }) => id));
  const spent = new Map(outgoings.map(({ month, total }) => [month, total]));
  const balance = income.flatMap(({ month, status, total, bySource }) => {
    const out = spent.get(month);
    if (status !== "complete" || out === undefined) return [];
    const kept = bySource.filter(({ sourceId }) => lasting.has(sourceId));
    return [{ month, saved: total - out, lasting: sumBy(kept, ({ amount }) => amount) }];
  });

  const accounts = owned.flatMap(({ result }) => result).filter((a) => a.liquid || a.class === "pension");
  const cards = byMonth(
    pastDebts.filter((debt) => !isLoan(debt)),
    "balance",
  );
  const values = new Map<Month, number>();
  for (const { month, balance: amount } of accounts.flatMap(({ series }) => series))
    values.set(month, (values.get(month) ?? 0) + amount);
  const investable = [...values]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, value]) => ({ month, value: value - (cards.get(month) ?? 0) }));

  const today = accounts.flatMap((account) => {
    const entry = account.series.find(({ month }) => month === now);
    return entry ? [{ class: account.class, balance: entry.balance, cost: entry.costBasis }] : [];
  });
  const invested = today.filter((a) => a.class === "investments");
  const fund = today.filter((a) => a.class === "pension");
  const costOf = (a: { balance: number; cost: number | undefined }) => a.cost ?? a.balance;
  const cash = sumBy(today, (a) => a.balance) - sumBy([...invested, ...fund], (a) => a.balance) - (cards.get(now) ?? 0);
  const market = sumBy(invested, (a) => a.balance);
  // Cards that owe more than the cash there is are paid by selling.
  const left = Math.max(0, market + Math.min(0, cash));
  return {
    now,
    outgoings,
    balance,
    investable,
    pools: {
      investments: left,
      cost: market > 0 ? (sumBy(invested, costOf) * left) / market : 0,
      cash: Math.max(0, cash),
      fund: sumBy(fund, (a) => a.balance),
      fundPaidIn: sumBy(fund, (a) => Math.min(a.balance, costOf(a))),
    },
    netWorth: worth[0]?.netWorth ?? null,
    instalments: byMonth(due.flatMap(({ result }) => result).filter(isLoan), "payment"),
    costUnknown: invested.some((a) => a.cost === undefined && a.balance > 0),
    paidInUnknown: fund.some((a) => a.cost === undefined && a.balance > 0),
  };
}
