import { type HostApi, invalidInput, writeRoutes } from "@tansuhq/sdk";
import { allocation, PERFORMANCE } from "./charts.ts";
import { readFilter } from "./filter.ts";
import { holdings } from "./holdings.ts";
import type { InstrumentStore } from "./instruments.ts";
import { type PriceStore, readPriceQuery } from "./prices.ts";
import { readTransactionQuery, type TransactionStore } from "./transactions.ts";

/** /instruments, /transactions and /prices: lists, a select's options, and add, change and delete. */
export const investmentRoutes =
  (
    instruments: InstrumentStore,
    transactions: TransactionStore,
    prices: PriceStore,
  ): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/instruments", async (c) => c.json({ rows: await instruments.list() }));
    app.get("/instruments/options", async (c) =>
      c.json(
        (await instruments.list()).map(({ id, name, symbol }) => ({
          value: id,
          label: name === symbol ? name : `${name} (${symbol})`,
        })),
      ),
    );
    writeRoutes(app, "/instruments", instruments);

    app.get("/transactions", async (c) => {
      const query = readTransactionQuery(c.req.query());
      return typeof query === "string" ? invalidInput(c, query) : c.json(await transactions.list(query));
    });
    writeRoutes(app, "/transactions", transactions);

    app.get("/prices", async (c) => {
      const query = readPriceQuery(c.req.query());
      return typeof query === "string" ? invalidInput(c, query) : c.json(await prices.list(query));
    });
    writeRoutes(app, "/prices", prices);
  };

/** What each instrument held is worth today, and how they did: all of them, or the one `instrumentId` names. */
export const holdingRoutes =
  (api: Parameters<typeof holdings>[0]): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/holdings", async (c) => c.json({ rows: await holdings(api) }));
    app.get("/allocation", async (c) => c.json(await allocation(api)));
    for (const [path, show] of Object.entries(PERFORMANCE))
      app.get(path, async (c) => {
        const filter = readFilter(c.req.query());
        return typeof filter === "string" ? invalidInput(c, filter) : c.json(await show(api, filter.instrumentId));
      });
  };
