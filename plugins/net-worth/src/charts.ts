import {
  type AssetAccount,
  type AssetBalances,
  type AssetClass,
  AssetClassSchema,
  addMonths,
  type MultiClient,
  monthsBetween,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { isMonth } from "./balances.ts";
import { netWorth } from "./net-worth.ts";

// What the pages show, computed on each request from every provider's
// answer: a household's accounts are few.

type Api = Pick<HostApi, "contracts" | "clock">;
type Query = Record<string, string | undefined>;
type Chart = { x: string[]; series: { key: string; values: (number | null)[] }[] };

const YEAR = 12;
const MAX_MONTHS = 600;

/** The last twelve months or the ones asked for, up to the current one; a string says what is wrong. */
async function monthly(api: Api, query: Query) {
  // An end left empty is one the user did not set.
  const [asked, until] = [query.from || null, query.to || null];
  if (![asked, until].every((month) => month === null || isMonth(month))) return "from and to are YYYY-MM months";
  const now = api.clock.month();
  const to = until !== null && until < now ? until : now;
  const from = asked ?? addMonths(to, 1 - YEAR);
  if (monthsBetween(from, to) >= MAX_MONTHS) return `at most ${MAX_MONTHS} months`;
  return from > to ? [] : netWorth(api, { from, to });
}

/** Assets, debts and what is left, from the first month with either. */
export async function trendChart(api: Api, query: Query): Promise<Chart | string> {
  const rows = await monthly(api, query);
  if (typeof rows === "string") return rows;
  return {
    x: rows.map(({ month }) => month),
    series: (["netWorth", "assets", "liabilities"] as const).map((key) => ({
      key,
      values: rows.map((row) => row[key]),
    })),
  };
}

/** The assets of each month, split by class; one the household has none of in all those months draws nothing. */
export async function classChart(api: Api, query: Query): Promise<Chart | string> {
  const rows = await monthly(api, query);
  if (typeof rows === "string") return rows;
  return {
    x: rows.map(({ month }) => month),
    series: AssetClassSchema.options.map((key) => {
      const values = rows.map(({ byClass }) => byClass.find((split) => split.class === key)?.amount ?? 0);
      return { key, values: values.some((amount) => amount > 0) ? values : values.map(() => null) };
    }),
  };
}

type Kpi = { value: number | null; previous: number | null };

/** The current month's net worth, against the same month a year before; null when there was nothing to count. */
export async function netWorthNow(api: Api): Promise<Kpi> {
  const at = async (month: string) => (await netWorth(api, { from: month, to: month }))[0]?.netWorth ?? null;
  const now = api.clock.month();
  const [value, previous] = await Promise.all([at(now), at(addMonths(now, -YEAR))]);
  return { value, previous };
}

const accountsAt = async ({ contracts }: Api, month: string) => {
  const assets = contracts.get("asset-balances@1") as MultiClient<AssetBalances> | null;
  const answers = (await assets?.accounts({ from: month, to: month })) ?? [];
  return answers.flatMap(({ provider, result }) => result.map((account: AssetAccount) => ({ provider, account })));
};

/** The same for what can be spent or sold within a month. */
export async function liquidNow(api: Api): Promise<Kpi> {
  const at = async (month: string) => {
    const accounts = await accountsAt(api, month);
    if (accounts.length === 0) return null;
    return accounts.reduce((sum, { account }) => sum + (account.liquid ? (account.series[0]?.balance ?? 0) : 0), 0);
  };
  const now = api.clock.month();
  const [value, previous] = await Promise.all([at(now), at(addMonths(now, -YEAR))]);
  return { value, previous };
}

/** Every plugin's accounts worth something this month, so that one counted twice can be seen. */
export async function holdings(api: Api): Promise<
  {
    id: string;
    name: string;
    class: AssetClass;
    plugin: string;
    balance: number;
    costBasis: number | null;
  }[]
> {
  return (await accountsAt(api, api.clock.month())).flatMap(({ provider, account }) => {
    const { balance = 0, costBasis = null } = account.series[0] ?? {};
    if (balance === 0) return [];
    // Ids are unique only within a provider.
    const id = `${provider}/${account.id}`;
    return [{ id, name: account.name, class: account.class, plugin: provider, balance, costBasis }];
  });
}
