import {
  type AssetAccount,
  type AssetBalances,
  type AssetMonth,
  type ContractImplementation,
  type MonthRange,
  monthsInRange,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { asc, desc, isNotNull, lte } from "drizzle-orm";
import type { AccountStore } from "./accounts.ts";
import { balances } from "./schema.ts";

/** Announces a write to the contract's consumers; without `months`, every month may have changed. */
export const announceChanges = (api: Pick<HostApi, "emit">) => (months?: string[]) =>
  api.emit("contract.changed", { contractId: "asset-balances@1", ...(months ? { months } : {}) });

type Recorded = Pick<AssetMonth, "month" | "balance" | "costBasis">;

/** The months of `range` from the first recorded one on, each with its own balance or the last one before it. */
export function carryForward(recorded: ReadonlyMap<string, Recorded>, range: MonthRange): AssetMonth[] {
  let last: Recorded | undefined;
  for (const row of recorded.values()) if (row.month < range.from && (!last || row.month > last.month)) last = row;
  const series: AssetMonth[] = [];
  for (const month of monthsInRange(range)) {
    const own = recorded.get(month);
    last = own ?? last;
    if (last) series.push({ ...last, month, carried: own === undefined });
  }
  return series;
}

/**
 * Provides `asset-balances@1`, whose ids are the table's as strings. When an
 * account has several balances for one month, the one entered by hand counts,
 * otherwise the one added last.
 */
export function provideAssets(api: Pick<HostApi, "db" | "clock" | "provide">, { list }: AccountStore): void {
  const implementation: ContractImplementation<AssetBalances> = {
    async accounts({ from, to }) {
      const now = api.clock.month();
      if (from > now) return [];
      const range = to > now ? { from, to: now } : { from, to };
      const rows = await api.db
        .select()
        .from(balances)
        .where(lte(balances.month, range.to))
        // The one that counts comes last, and replaces the others in the map.
        .orderBy(asc(balances.accountId), asc(balances.month), desc(isNotNull(balances.connector)), asc(balances.id));
      const recorded = new Map<number, Map<string, Recorded>>();
      for (const { accountId, month, balance, costBasis } of rows) {
        const months = recorded.get(accountId) ?? new Map<string, Recorded>();
        recorded.set(accountId, months);
        months.set(month, { month, balance, ...(costBasis === null ? {} : { costBasis }) });
      }
      const listed: AssetAccount[] = [];
      for (const { id, name, class: assetClass, liquid } of await list()) {
        const series = carryForward(recorded.get(id) ?? new Map(), range);
        if (series.length > 0) listed.push({ id: String(id), name, class: assetClass, liquid, series });
      }
      return listed;
    },
  };
  api.provide("asset-balances@1", implementation);
}
