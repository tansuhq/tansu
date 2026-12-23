import { definePlugin } from "@tansuhq/sdk";
import { instrumentStore } from "./instruments.ts";
import { priceStore } from "./prices.ts";
import { investmentRoutes } from "./routes.ts";
import { transactionStore } from "./transactions.ts";

// The investments plugin (ADR 0013): what the household holds on the market,
// from its trades and what each unit is worth. It owns the tables of migrations/.
export default definePlugin({
  setup(api) {
    const instruments = instrumentStore(api);
    api.routes(investmentRoutes(instruments, transactionStore(api, instruments), priceStore(api, instruments)));
  },
});
