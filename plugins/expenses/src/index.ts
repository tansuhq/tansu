import { definePlugin } from "@tansuhq/sdk";
import { categoryStore } from "./categories.ts";
import { announceChanges, provideExpenses } from "./contracts.ts";
import { exportExpenses, importExpenses } from "./data-export.ts";
import { ingestExpenses, releaseExpenses } from "./ingest.ts";
import { recurringStore } from "./recurring.ts";
import { analysisRoutes, categoryRoutes, recurringRoutes, transactionRoutes } from "./routes.ts";
import { expenseTools } from "./tools.ts";
import { transactionStore } from "./transactions.ts";

// The expenses plugin (ADR 0013): the household's spending, by transaction
// and category. It owns the tables of migrations/; its contracts and pages
// register here as their slices land (docs/roadmap.md, M3).
export default definePlugin({
  setup(api) {
    const changed = announceChanges(api);
    const categories = categoryStore(api, () => changed());
    const transactions = transactionStore(api, categories, changed);
    const recurring = recurringStore(api, categories, changed);
    provideExpenses(api, categories, transactions);
    api.ingest("expenses.ingest@1", {
      ingest: ingestExpenses(api, categories, changed),
      release: releaseExpenses(api, changed),
    });
    // Just after midnight on the first; a run missed while the server was down happens at boot.
    api.schedule("recurring", { every: "month", day: 1, at: "00:05" }, () => recurring.fillAll());
    api.exportData(() => exportExpenses(api, categories));
    api.importData(importExpenses(api, categories, recurring, () => changed()));
    expenseTools(api, categories);
    api.routes((app) => {
      categoryRoutes(categories)(app);
      transactionRoutes(transactions)(app);
      recurringRoutes(recurring)(app);
      analysisRoutes(api)(app);
    });
  },
});
