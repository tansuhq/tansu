import { type HostApi, invalidInput, writeRoutes } from "@tansuhq/sdk";
import type { InstrumentStore } from "./instruments.ts";
import { readTransactionQuery, type TransactionStore } from "./transactions.ts";

/** /instruments and /transactions: lists, a select's options, and add, change and delete. */
export const investmentRoutes =
  (instruments: InstrumentStore, transactions: TransactionStore): Parameters<HostApi["routes"]>[0] =>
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
  };
