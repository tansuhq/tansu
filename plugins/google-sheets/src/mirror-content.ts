import {
  addMonths,
  type ExpenseTransactions,
  MAX_RANGE_MONTHS,
  type Month,
  type MonthlyExpenses,
  type MonthlyIncome,
  type NetWorthSeries,
  type SingleClient,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import type { DatasetId } from "@tansuhq/sdk/tabular";
import type { OwnTab } from "./client.ts";

// What a mirror's two tabs hold. Data that came from the same spreadsheet is
// left out: a formula on the copy could feed the tab it was read from.

type Api = Pick<HostApi, "contracts" | "clock" | "instance">;
export type Content = Pick<OwnTab, "title" | "columns" | "rows">;

/** Rows past the end of this many months from now are nobody's yet. */
const AHEAD = 12;
const PAGE = 1000;

// The sheet keeps them as data, so they are in the instance's language, not in the reader's.
const WORDS = {
  en: {
    expenses: "Expenses",
    months: "Months",
    date: "Date",
    amount: "Amount",
    category: "Category",
    merchant: "Merchant",
    description: "Description",
    month: "Month",
    income: "Income",
    netWorth: "Net worth",
  },
  it: {
    expenses: "Spese",
    months: "Mesi",
    date: "Data",
    amount: "Importo",
    category: "Categoria",
    merchant: "Negozio",
    description: "Descrizione",
    month: "Mese",
    income: "Entrate",
    netWorth: "Patrimonio netto",
  },
};

/** What the links of the same spreadsheet write: their sources, and the kinds of data. */
export type Own = { sources: ReadonlySet<string>; datasets: ReadonlySet<DatasetId> };
export const TOTALS = ["expenses", "income", "netWorth"] as const;
export type Total = (typeof TOTALS)[number];
/** The datasets a total is made of. */
const PARTS: Record<Total, readonly DatasetId[]> = {
  expenses: ["expenses"],
  income: ["income"],
  netWorth: ["balances", "investments", "debts"],
};

/**
 * The tabs as they should be; `expenses` is null when no plugin keeps any.
 * `blank` names the totals left empty: the sheet itself feeds them, or no
 * plugin gives them. Their column stays, so that no other one moves.
 */
export async function mirrorContent(
  { contracts, clock, instance }: Api,
  own: Own,
): Promise<{ expenses: Content | null; months: Content; blank: Total[] }> {
  const words = instance.language === "it" ? WORDS.it : WORDS.en;
  const now = clock.now().toISOString().slice(0, 7);
  const range = { from: addMonths(now, AHEAD + 1 - MAX_RANGE_MONTHS), to: addMonths(now, AHEAD) };
  const major = (minor: number) => minor / 10 ** instance.currencyExponent;

  const transactions = contracts.get("expense-transactions@1") as SingleClient<ExpenseTransactions> | null;
  const spent: OwnTab["rows"] = [];
  if (transactions) {
    const names = new Map((await transactions.categories()).map(({ id, name }) => [id, name]));
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof transactions.list>> = await transactions.list({
        ...range,
        limit: PAGE,
        cursor,
      });
      for (const { date, amount, categoryId, merchant, description, source } of page.rows)
        if (source === null || !own.sources.has(source))
          spent.push([date, major(amount), names.get(categoryId) ?? null, merchant, description]);
      cursor = page.nextCursor;
    } while (cursor !== null);
  }

  const expenses = contracts.get("monthly-expenses@1") as SingleClient<MonthlyExpenses> | null;
  const income = contracts.get("monthly-income@1") as SingleClient<MonthlyIncome> | null;
  const netWorth = contracts.get("net-worth-series@1") as SingleClient<NetWorthSeries> | null;
  const recorded = (rows: { month: Month; status: string; total: number }[]) =>
    rows.filter(({ status }) => status !== "none").map(({ month, total }) => [month, total] as const);
  const series: Record<Total, (() => Promise<(readonly [Month, number])[]>) | null> = {
    expenses: expenses && (async () => recorded(await expenses.series(range))),
    income: income && (async () => recorded(await income.series(range))),
    netWorth: netWorth && (async () => (await netWorth.series(range)).map((row) => [row.month, row.netWorth] as const)),
  };
  const blank: Total[] = [];
  const byMonth = new Map<Month, Partial<Record<Total, number>>>();
  for (const total of TOTALS) {
    const read = PARTS[total].some((dataset) => own.datasets.has(dataset)) ? null : series[total];
    if (!read) blank.push(total);
    else for (const [month, amount] of await read()) byMonth.set(month, { ...byMonth.get(month), [total]: amount });
  }

  return {
    blank,
    expenses: transactions && {
      title: `Tansu · ${words.expenses}`,
      columns: [
        { title: words.date, kind: "date" },
        { title: words.amount, kind: "money" },
        { title: words.category, kind: "text" },
        { title: words.merchant, kind: "text" },
        { title: words.description, kind: "text" },
      ],
      rows: spent,
    },
    months: {
      title: `Tansu · ${words.months}`,
      columns: [
        { title: words.month, kind: "month" },
        ...TOTALS.map((total) => ({ title: words[total], kind: "money" as const })),
      ],
      rows: [...byMonth]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([month, totals]) => [
          `${month}-01`,
          ...TOTALS.map((total) => {
            const amount = totals[total];
            return amount === undefined ? null : major(amount);
          }),
        ]),
    },
  };
}
