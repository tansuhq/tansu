import { type HostApi, invalidInput, writeRoutes } from "@tansuhq/sdk";
import type { AccountStore } from "./accounts.ts";
import { type BalanceStore, readBalanceQuery } from "./balances.ts";
import { classChart, holdings, liquidNow, netWorthNow, trendChart } from "./charts.ts";

/** /accounts and /balances: lists, a select's options, and add, change and delete. */
export const netWorthRoutes =
  (accounts: AccountStore, balances: BalanceStore): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/accounts", async (c) => c.json({ rows: await accounts.list() }));
    app.get("/accounts/options", async (c) =>
      c.json((await accounts.list()).map(({ id, name }) => ({ value: id, label: name }))),
    );
    writeRoutes(app, "/accounts", accounts);

    app.get("/balances", async (c) => {
      const query = readBalanceQuery(c.req.query());
      return typeof query === "string" ? invalidInput(c, query) : c.json(await balances.list(query));
    });
    writeRoutes(app, "/balances", balances);
  };

/** What the charts, the KPIs and the table of every plugin's accounts show. */
export const chartRoutes =
  (api: Pick<HostApi, "contracts" | "clock">): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/kpi/now", async (c) => c.json(await netWorthNow(api)));
    app.get("/kpi/liquid", async (c) => c.json(await liquidNow(api)));
    app.get("/holdings", async (c) => c.json({ rows: await holdings(api) }));
    for (const [path, chart] of [
      ["/series/net-worth", trendChart],
      ["/series/by-class", classChart],
    ] as const)
      app.get(path, async (c) => {
        const data = await chart(api, c.req.query());
        return typeof data === "string" ? invalidInput(c, data) : c.json(data);
      });
  };
