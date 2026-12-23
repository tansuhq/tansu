import { definePlugin } from "@tansuhq/sdk";
import { accountStore } from "./accounts.ts";
import { balanceStore } from "./balances.ts";
import { netWorthRoutes } from "./routes.ts";
import { announceChanges, provideAssets } from "./series.ts";

// The net-worth plugin (ADR 0013): what the household owns, by account and
// month. It owns the tables of migrations/.
export default definePlugin({
  setup(api) {
    const changed = announceChanges(api);
    const accounts = accountStore(api, () => changed());
    const balances = balanceStore(api, accounts, changed);
    provideAssets(api, accounts);
    api.routes(netWorthRoutes(accounts, balances));
  },
});
