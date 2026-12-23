import { definePlugin, type HostApi } from "@tansuhq/sdk";
import { type SheetClient, SheetError } from "./client.ts";
import { exportLinks, importLinks } from "./data-export.ts";
import { linkStore } from "./links.ts";
import { restClient } from "./rest-client.ts";
import { sheetRoutes } from "./routes.ts";

/** How the plugin gets into a spreadsheet. */
export type SignIn = {
  connect(spreadsheetId: string): SheetClient;
  /** The address to share a sheet with. */
  account(): string | null;
};

// Signing in with a service account comes with M7-13: until then every sheet is out of reach.
const nobody = ({ http, signal }: HostApi): SignIn => ({
  connect: (id) =>
    restClient({ id, fetch: http.fetch, signal, token: () => Promise.reject(new SheetError("credentials")) }),
  account: () => null,
});

/** The plugin, over any way in: a test brings a sheet of its own. */
export const googleSheets = (signIn: (api: HostApi) => SignIn) =>
  definePlugin({
    setup(api) {
      const { connect, account } = signIn(api);
      const store = linkStore(api, connect);
      api.routes(sheetRoutes(api, store, account));
      api.exportData(() => exportLinks(api));
      api.importData(importLinks(api));
      // Off the hour, when every other program on Google's quota asks.
      api.schedule("sync", { every: "hour", minute: 23 }, ({ signal }) => store.syncAll(signal));
    },
  });

// The google-sheets connector (ADR 0008): tabs of the user's own
// spreadsheets, mapped to what other plugins keep and read again every hour.
export default googleSheets(nobody);
