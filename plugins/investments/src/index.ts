import { definePlugin } from "@tansuhq/sdk";
import { exportInvestments, importInvestments } from "./data-export.ts";
import { ingestTransactions } from "./ingest.ts";
import { instrumentStore } from "./instruments.ts";
import { priceStore } from "./prices.ts";
import { announceChanges, provideAssets } from "./provide.ts";
import { holdingRoutes, investmentRoutes } from "./routes.ts";
import { transactionStore } from "./transactions.ts";

// The investments plugin (ADR 0013): what the household holds on the market,
// from its trades and what each unit is worth. It owns the tables of
// migrations/.
export default definePlugin({
  setup(api) {
    const changed = announceChanges(api);
    const instruments = instrumentStore(api, () => changed());
    provideAssets(api, changed);
    const ingest = ingestTransactions(api, changed);
    api.ingest("investments.ingest@1", (batch) => ingest(batch as Parameters<typeof ingest>[0]));
    api.exportData(() => exportInvestments(api));
    api.importData(importInvestments(api, () => changed()));
    api.routes(
      investmentRoutes(instruments, transactionStore(api, instruments, changed), priceStore(api, instruments, changed)),
    );
    api.routes(holdingRoutes(api));
  },
});
