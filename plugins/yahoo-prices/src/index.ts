import { definePlugin } from "@tansuhq/sdk";
import { priceCache } from "./cache.ts";
import { providePrices } from "./provide.ts";
import { cacheRoutes } from "./routes.ts";

// The yahoo-prices plugin (ADR 0013): daily closes from Yahoo Finance for the
// instruments other plugins ask about, kept in its own tables. It makes no
// request until an admin turns it on (config.schema.json).
export default definePlugin({
  setup(api) {
    const cache = priceCache(api, (months) => api.emit("contract.changed", { contractId: "price-history@1", months }));
    providePrices(api, cache);
    api.routes(cacheRoutes(api, cache));
    // After the last exchange of the instance's day has closed, for Europe and the Americas alike.
    api.schedule("refresh", { every: "day", at: "23:30" }, async ({ signal }) => {
      if (cache.enabled()) api.logger.info("prices refreshed", await cache.refresh("all", signal));
    });
  },
});
