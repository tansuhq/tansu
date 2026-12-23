import { type HostApi, invalidInput, writeRoutes } from "@tansuhq/sdk";
import type { AccountStore } from "./accounts.ts";
import { type BalanceStore, readBalanceQuery } from "./balances.ts";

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
