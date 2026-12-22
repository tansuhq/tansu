import { definePlugin } from "@tansuhq/sdk";
import { categoryStore } from "./categories.ts";
import { categoryRoutes } from "./routes.ts";

// The expenses plugin (ADR 0013): the household's spending, by transaction
// and category. It owns the tables of migrations/; its contracts and pages
// register here as their slices land (docs/roadmap.md, M3).
export default definePlugin({
  setup(api) {
    const categories = categoryStore(api);
    api.routes(categoryRoutes(categories));
  },
});
