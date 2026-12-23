import { definePlugin } from "@tansuhq/sdk";
import { announceChanges, provideIncome } from "./contracts.ts";
import { exportIncome, importIncome } from "./data-export.ts";
import { entryStore } from "./entries.ts";
import { ingestIncome, releaseIncome } from "./ingest.ts";
import { chartRoutes, incomeRoutes } from "./routes.ts";
import { sourceStore } from "./sources.ts";

// The income plugin (ADR 0013): what the household receives, net of tax, by
// source and month. It owns the tables of migrations/.
export default definePlugin({
  setup(api) {
    const changed = announceChanges(api);
    const sources = sourceStore(api, () => changed());
    const entries = entryStore(api, sources, changed);
    provideIncome(api, sources);
    api.ingest("income.ingest@1", { ingest: ingestIncome(api, changed), release: releaseIncome(api, changed) });
    api.exportData(() => exportIncome(api));
    api.importData(importIncome(api, () => changed()));
    api.routes(incomeRoutes(sources, entries));
    api.routes(chartRoutes(api));
  },
});
