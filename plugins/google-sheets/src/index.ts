import { definePlugin, type HostApi } from "@tansuhq/sdk";
import { bridgeStore } from "./bridges.ts";
import type { SheetClient, SheetWriter } from "./client.ts";
import { exportLinks, importLinks } from "./data-export.ts";
import { linkStore } from "./links.ts";
import { mirrorStore } from "./mirrors.ts";
import { restClient } from "./rest-client.ts";
import { sheetRoutes } from "./routes.ts";
import { type Access, readAccount, tokenSource } from "./service-account.ts";
import { turns } from "./turns.ts";

/** How the plugin gets into a spreadsheet. */
export type SignIn = {
  connect(spreadsheetId: string): SheetClient;
  /** The same, with leave to write: only for a spreadsheet the user wants a copy in. */
  connectWriter(spreadsheetId: string): SheetWriter;
  /** The address to share a sheet with. */
  account(): string | null;
};

/** With the key an admin pasted in the settings, read again at each request because it may change. */
const serviceAccount = (api: HostApi): SignIn => {
  const { http, clock, signal } = api;
  const key = () => readAccount(api.config.serviceAccountKey);
  const tokenFor = tokenSource({ fetch: http.fetch, clock, account: key });
  const client = (id: string, access: Access) =>
    restClient({ id, fetch: http.fetch, signal, account: key()?.email, token: () => tokenFor(access) });
  return {
    connect: (id) => client(id, "read"),
    connectWriter: (id) => client(id, "write"),
    account: () => key()?.email ?? null,
  };
};

/** The plugin, over any way in: a test brings a sheet of its own. */
export const googleSheets = (signIn: (api: HostApi) => SignIn) =>
  definePlugin({
    setup(api) {
      const { connect, connectWriter, account } = signIn(api);
      const inTurn = turns();
      const bridges = bridgeStore(api);
      const store = linkStore(api, (id) => bridges.client(id, connect), inTurn);
      const mirrors = mirrorStore(api, connectWriter, inTurn);
      api.routes(sheetRoutes(api, store, mirrors, bridges, account));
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
export default googleSheets(serviceAccount);
