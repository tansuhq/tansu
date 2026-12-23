import { definePlugin, type HostApi } from "@tansuhq/sdk";
import { type SheetClient, SheetError, type SheetWriter } from "./client.ts";
import { exportLinks, importLinks } from "./data-export.ts";
import { linkStore } from "./links.ts";
import { mirrorStore } from "./mirrors.ts";
import { restClient } from "./rest-client.ts";
import { sheetRoutes } from "./routes.ts";
import { turns } from "./turns.ts";

/** How the plugin gets into a spreadsheet. */
export type SignIn = {
  connect(spreadsheetId: string): SheetClient;
  /** The same, with leave to write: only for a spreadsheet the user wants a copy in. */
  connectWriter(spreadsheetId: string): SheetWriter;
  /** The address to share a sheet with. */
  account(): string | null;
};

// Signing in with a service account comes with M7-13: until then every sheet is out of reach.
const nobody = ({ http, signal }: HostApi): SignIn => {
  const connect = (id: string) =>
    restClient({ id, fetch: http.fetch, signal, token: () => Promise.reject(new SheetError("credentials")) });
  return { connect, connectWriter: connect, account: () => null };
};

/** The plugin, over any way in: a test brings a sheet of its own. */
export const googleSheets = (signIn: (api: HostApi) => SignIn) =>
  definePlugin({
    setup(api) {
      const { connect, connectWriter, account } = signIn(api);
      const inTurn = turns();
      const store = linkStore(api, connect, inTurn);
      const mirrors = mirrorStore(api, connectWriter, inTurn);
      api.routes(sheetRoutes(api, store, mirrors, account));
      api.exportData(() => exportLinks(api));
      api.importData(importLinks(api));
      // Off the hour, when every other program on Google's quota asks.
      api.schedule("sync", { every: "hour", minute: 23 }, async ({ signal }) => {
        await store.syncAll(signal);
        await mirrors.copyAll(signal);
      });
    },
  });

// The google-sheets connector (ADR 0008): tabs of the user's own
// spreadsheets, mapped to what other plugins keep and read again every hour.
export default googleSheets(nobody);
