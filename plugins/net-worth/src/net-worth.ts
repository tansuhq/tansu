import {
  type AssetBalances,
  type AssetClass,
  AssetClassSchema,
  type ContractImplementation,
  type Liabilities,
  type MonthRange,
  type MultiClient,
  monthsInRange,
  type NetWorthMonth,
  type NetWorthSeries,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";

const SUMMED = ["asset-balances@1", "liabilities@1"];

/**
 * What every provider of assets reports, this plugin included, minus what
 * every provider of liabilities does: one row a month, from the first with
 * either to the current one. A provider that fails fails the whole answer: a
 * net worth without one of its parts would look like a loss.
 */
export async function netWorth(
  { contracts, clock }: Pick<HostApi, "contracts" | "clock">,
  { from, to }: MonthRange,
): Promise<NetWorthMonth[]> {
  const now = clock.month();
  if (from > now) return [];
  const range = to > now ? { from, to: now } : { from, to };
  const assets = contracts.get("asset-balances@1") as MultiClient<AssetBalances> | null;
  const debts = contracts.get("liabilities@1") as MultiClient<Liabilities> | null;
  const [owned, owed] = await Promise.all([assets?.accounts(range) ?? [], debts?.list(range) ?? []]);

  const months = new Map(
    [...monthsInRange(range)].map((month) => [
      month,
      { any: false, byClass: new Map<AssetClass, number>(), liabilities: 0 },
    ]),
  );
  for (const account of owned.flatMap(({ result }) => result))
    for (const { month, balance } of account.series) {
      const row = months.get(month);
      if (!row) continue;
      row.any = true;
      row.byClass.set(account.class, (row.byClass.get(account.class) ?? 0) + balance);
    }
  for (const { month, balance } of owed.flatMap(({ result }) => result).flatMap(({ schedule }) => schedule)) {
    const row = months.get(month);
    if (!row) continue;
    row.any = true;
    row.liabilities += balance;
  }

  const rows = [...months];
  const first = rows.findIndex(([, { any }]) => any);
  if (first < 0) return [];
  return rows.slice(first).map(([month, { byClass, liabilities }]) => {
    // In the classes' own order, whichever provider answered first.
    const split = AssetClassSchema.options
      .filter((name) => byClass.has(name))
      .map((name) => ({ class: name, amount: byClass.get(name) as number }));
    const total = split.reduce((sum, { amount }) => sum + amount, 0);
    return { month, assets: total, liabilities, netWorth: total - liabilities, byClass: split };
  });
}

/** Provides `net-worth-series@1`, and passes on every change of what it sums. */
export function provideNetWorth(api: Pick<HostApi, "contracts" | "clock" | "provide" | "on" | "emit">): void {
  const implementation: ContractImplementation<NetWorthSeries> = { series: (range) => netWorth(api, range) };
  api.provide("net-worth-series@1", implementation);
  api.on("contract.changed", ({ contractId, months }) => {
    if (SUMMED.includes(contractId))
      api.emit("contract.changed", { contractId: "net-worth-series@1", ...(months ? { months } : {}) });
  });
}
