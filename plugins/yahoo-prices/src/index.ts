import { definePlugin } from "@tansuhq/sdk";
import { priceCache } from "./cache.ts";
import { providePrices } from "./provide.ts";

// The yahoo-prices plugin (ADR 0013): daily closes from Yahoo Finance for the
// instruments other plugins ask about, kept in its own tables. It makes no
// request until an admin turns it on (config.schema.json).
export default definePlugin({
  setup(api) {
    const cache = priceCache(api, (months) => api.emit("contract.changed", { contractId: "price-history@1", months }));
    providePrices(api, cache);
  },
});
