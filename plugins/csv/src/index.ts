import { definePlugin } from "@tansuhq/sdk";
import { exportImports, importImports } from "./data-export.ts";
import { csvRoutes } from "./routes.ts";
import { sourceStore } from "./sources.ts";

// The csv connector (ADR 0008, import once): the page reads the user's file
// and maps its columns, and the plugin hands the rows to whoever keeps them.
export default definePlugin({
  setup(api) {
    api.routes(csvRoutes(api, sourceStore(api)));
    api.exportData(() => exportImports(api));
    api.importData(importImports(api));
  },
});
