import type { ContractImplementation, PriceHistory } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import type { PriceCache } from "./cache.ts";

/** Provides `price-history@1` from the cache, never past today: an exchange can be a day ahead of the instance. */
export function providePrices(api: Pick<HostApi, "provide" | "clock">, cache: PriceCache): void {
  const implementation: ContractImplementation<PriceHistory> = {
    async history({ instrument, from, to }) {
      const row = await cache.read(instrument);
      if (!row?.currency || !row.asOf) return null;
      const today = api.clock.today();
      const closes = (await cache.known(row.id, from)).filter(({ date }) => date <= to && date <= today);
      return { currency: row.currency, closes, asOf: row.asOf };
    },
    async latest({ instrument }) {
      const row = await cache.read(instrument);
      if (!row?.currency) return null;
      const today = api.clock.today();
      const last = (await cache.known(row.id, "")).findLast(({ date }) => date <= today);
      return last ? { ...last, currency: row.currency } : null;
    },
  };
  api.provide("price-history@1", implementation);
}
