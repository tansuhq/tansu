import { type HostApi, writeRoutes } from "@tansuhq/sdk";
import type { LiabilityStore } from "./liabilities.ts";

/** /liabilities: the list, and add, change and delete. */
export const debtRoutes =
  (liabilities: LiabilityStore): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/liabilities", async (c) =>
      c.json({ rows: (await liabilities.list()).map(({ nameKey: _key, ...row }) => row) }),
    );
    writeRoutes(app, "/liabilities", liabilities);
  };
