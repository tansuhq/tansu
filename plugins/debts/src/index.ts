import { definePlugin } from "@tansuhq/sdk";
import { liabilityStore } from "./liabilities.ts";
import { debtRoutes } from "./routes.ts";

// The debts plugin (ADR 0013): what the household owes. It owns the tables
// of migrations/.
export default definePlugin({
  setup(api) {
    api.routes(debtRoutes(liabilityStore(api)));
  },
});
