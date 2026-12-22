import { definePlugin } from "@tansuhq/sdk";
import { categoryStore } from "./categories.ts";
import { announceChanges, provideExpenses } from "./contracts.ts";
import { categoryRoutes, transactionRoutes } from "./routes.ts";
import { transactionStore } from "./transactions.ts";

// The expenses plugin (ADR 0013): the household's spending, by transaction
// and category. It owns the tables of migrations/; its contracts and pages
// register here as their slices land (docs/roadmap.md, M3).
export default definePlugin({
  setup(api) {
    const changed = announceChanges(api);
    const categories = categoryStore(api, () => changed());
    const transactions = transactionStore(api, categories, changed);
    provideExpenses(api, categories, transactions);
    api.routes((app) => {
      categoryRoutes(categories)(app);
      transactionRoutes(transactions)(app);
    });
  },
});
