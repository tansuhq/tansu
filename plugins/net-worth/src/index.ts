import { definePlugin } from "@tansuhq/sdk";
import { accountStore } from "./accounts.ts";
import { balanceStore } from "./balances.ts";
import { exportNetWorth, importNetWorth } from "./data-export.ts";
import { ingestBalances, releaseBalances } from "./ingest.ts";
import { provideNetWorth } from "./net-worth.ts";
import { chartRoutes, netWorthRoutes } from "./routes.ts";
import { announceChanges, provideAssets } from "./series.ts";
import { netWorthTools } from "./tools.ts";

// The net-worth plugin (ADR 0013): what the household owns, by account and
// month, and what that leaves once every plugin's assets and debts are
// counted. It owns the tables of migrations/.
export default definePlugin({
  setup(api) {
    const changed = announceChanges(api);
    const accounts = accountStore(api, () => changed());
    const balances = balanceStore(api, accounts, changed);
    provideAssets(api, accounts);
    provideNetWorth(api);
    api.ingest("asset-balances.ingest@1", {
      ingest: ingestBalances(api, changed),
      release: releaseBalances(api, changed),
    });
    api.exportData(() => exportNetWorth(api));
    api.importData(importNetWorth(api, () => changed()));
    netWorthTools(api);
    api.routes(netWorthRoutes(accounts, balances));
    api.routes(chartRoutes(api));
  },
});
