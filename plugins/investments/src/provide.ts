import {
  type AssetAccount,
  type AssetBalances,
  type AssetMonth,
  type ContractImplementation,
  type IsoDate,
  type Month,
  type MonthRange,
  monthsInRange,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { readHoldings } from "./holdings.ts";
import type { Day } from "./timeline.ts";

/** Announces a write to the contract's consumers; without `months`, every month may have changed. */
export const announceChanges = (api: Pick<HostApi, "emit">) => (months?: string[]) =>
  api.emit("contract.changed", { contractId: "asset-balances@1", ...(months ? { months } : {}) });

/** A holding at each month end of `range`, from its first trade on: the last day known by then, carried when it is of an earlier month. */
export function monthEnds(days: readonly Day[], range: MonthRange): AssetMonth[] {
  const series: AssetMonth[] = [];
  let next = 0;
  for (const month of monthsInRange(range)) {
    while ((days[next]?.date.slice(0, 7) ?? "9999") <= month) next += 1;
    const last = days[next - 1];
    if (!last) continue;
    series.push({ month, balance: last.value, costBasis: last.cost, carried: last.date.slice(0, 7) !== month });
  }
  return series;
}

const lastDay = (month: Month): IsoDate =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);

/**
 * Provides `asset-balances@1`: each instrument ever held is an account, whose
 * id is the table's as a string. New prices change what they are worth.
 */
export function provideAssets(
  api: Parameters<typeof readHoldings>[0] & Pick<HostApi, "provide" | "on">,
  changed: (months?: string[]) => void,
): void {
  const implementation: ContractImplementation<AssetBalances> = {
    async accounts({ from, to }) {
      const now = api.clock.month();
      if (from > now) return [];
      const range = to > now ? { from, to: now } : { from, to };
      const until = to >= now ? api.clock.today() : lastDay(to);
      return (await readHoldings(api, until)).flatMap(({ instrument: { id, name }, days }): AssetAccount[] => {
        const series = monthEnds(days, range);
        return series.length > 0 ? [{ id: String(id), name, class: "investments", liquid: true, series }] : [];
      });
    },
  };
  api.provide("asset-balances@1", implementation);
  api.on("contract.changed", ({ contractId, months }) => {
    if (contractId === "price-history@1") changed(months);
  });
}
