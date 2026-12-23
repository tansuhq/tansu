import { definePlugin } from "@tansuhq/sdk";
import { fiRoutes } from "./routes.ts";
import { projectionTool } from "./tools.ts";

// The financial-independence plugin (ADR 0013): it keeps no data and changes
// none. It reads what the other plugins know, and simulates (docs/model.md).
export default definePlugin({
  setup(api) {
    api.routes(fiRoutes(api));
    projectionTool(api);
  },
});
