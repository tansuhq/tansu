import { definePlugin } from "@tansuhq/sdk";
import { balanceStore } from "./balances.ts";
import { exportDebts, importDebts } from "./data-export.ts";
import { ingestSchedules } from "./ingest.ts";
import { liabilityStore } from "./liabilities.ts";
import { announceChanges, provideLiabilities } from "./provide.ts";
import { chartRoutes, debtRoutes } from "./routes.ts";

// The debts plugin (ADR 0013): what the household owes, from the terms of a
// loan or from the balances on record. It owns the tables of migrations/.
export default definePlugin({
  setup(api) {
    const changed = announceChanges(api);
    const liabilities = liabilityStore(api, () => changed());
    provideLiabilities(api, liabilities);
    const ingest = ingestSchedules(api, changed);
    api.ingest("debts.ingest@1", (batch) => ingest(batch as Parameters<typeof ingest>[0]));
    api.exportData(() => exportDebts(api));
    api.importData(importDebts(api, () => changed()));
    api.routes(debtRoutes(api, liabilities, balanceStore(api, liabilities, changed)));
    api.routes(chartRoutes(api, liabilities));
  },
});
