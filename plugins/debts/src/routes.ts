import { type HostApi, invalidInput, writeRoutes } from "@tansuhq/sdk";
import { type BalanceStore, readBalanceQuery } from "./balances.ts";
import { overview, owedChart, owedNow, paidNow } from "./charts.ts";
import type { LiabilityStore } from "./liabilities.ts";

type Routes = Parameters<HostApi["routes"]>[0];

/** /liabilities and /balances: lists, a select's options, and add, change and delete. */
export const debtRoutes =
  (api: Pick<HostApi, "db" | "clock">, liabilities: LiabilityStore, balances: BalanceStore): Routes =>
  (app) => {
    app.get("/liabilities", async (c) => c.json({ rows: await overview(api, liabilities) }));
    app.get("/liabilities/options", async (c) =>
      c.json((await liabilities.list()).map(({ id, name }) => ({ value: id, label: name }))),
    );
    writeRoutes(app, "/liabilities", liabilities);

    app.get("/balances", async (c) => {
      const query = readBalanceQuery(c.req.query());
      return typeof query === "string" ? invalidInput(c, query) : c.json({ rows: await balances.list(query) });
    });
    writeRoutes(app, "/balances", balances);
  };

/** What the chart and the KPIs show. */
export const chartRoutes =
  (api: Pick<HostApi, "db" | "clock">, liabilities: LiabilityStore): Routes =>
  (app) => {
    app.get("/kpi/owed", async (c) => c.json(await owedNow(api, liabilities)));
    app.get("/kpi/paid", async (c) => c.json(await paidNow(api, liabilities)));
    app.get("/series/owed", async (c) => c.json(await owedChart(api, liabilities)));
  };
