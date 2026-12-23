import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, readMigrations } from "@tansuhq/adapter-node";
import { type ApiEnv, CORE_MIGRATIONS_OWNER, type DiscoveredPlugin, loadPlugins, runMigrations } from "@tansuhq/core";
import { Hono } from "hono";
import { afterEach, expect, it } from "vitest";
import { coreMigrationsDir, coreVersion, PROVISIONAL_INSTANCE } from "../src/boot.ts";

// M4: net worth is what the household owns minus what it owes, across two
// plugins that know nothing of each other (rule 32), through the real loader.

const root = join(import.meta.dirname, "../../../plugins");
function standard(name: string): DiscoveredPlugin {
  const location = join(root, name);
  return {
    source: "standard",
    location,
    packageJson: JSON.parse(readFileSync(join(location, "package.json"), "utf8")),
    packageError: null,
    readMigrations: () => readMigrations(join(location, "migrations")),
    // By path: the plugins are no dependencies of the server's TypeScript project.
    importEntry: () => import(join(location, "src/index.ts")),
  };
}

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

async function load(...names: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "tansu-balance-sheet-"));
  const adapter = openDatabase(join(dir, "tansu.sqlite"));
  closing.push(() => adapter.close());
  const backupDir = join(dir, "backups");
  const core = { owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrationsDir()) };
  await runMigrations(adapter, [core], { backupDir });
  const host = await loadPlugins({
    adapter,
    discovered: names.map(standard),
    coreVersion: coreVersion(),
    runtime: "node",
    instance: PROVISIONAL_INSTANCE,
    backupDir,
    log: () => {},
  });
  closing.push(async () => host.stop());
  expect(host.plugins.map(({ state }) => state)).toEqual(names.map(() => "ready"));
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    c.set("user", { id: 1, name: "ada", role: "editor" } as unknown as ApiEnv["Variables"]["user"]);
    await next();
  });
  host.mountRoutes(app);
  const post = async (path: string, body: object) => {
    const headers = { "content-type": "application/json" };
    const response = await app.request(`/p/${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    expect(response.status, await response.clone().text()).toBe(201);
  };
  return {
    post,
    netWorth: async () => ((await (await app.request("/p/net-worth/kpi/now")).json()) as { value: number }).value,
  };
}

const now = new Date().toISOString().slice(0, 7);

it("net worth falls by what is owed when debts runs beside net-worth, in either order", async () => {
  for (const names of [
    ["debts", "net-worth"],
    ["net-worth", "debts"],
  ]) {
    const { post, netWorth } = await load(...names);
    await post("net-worth/accounts", { name: "Conto", class: "cash" });
    await post("net-worth/balances", { month: now, balance: 150_000, accountId: 1 });
    expect(await netWorth()).toBe(150_000);
    await post("debts/liabilities", { name: "Card", kind: "credit" });
    await post("debts/balances", { month: now, balance: 40_000, liabilityId: 1 });
    expect(await netWorth()).toBe(110_000);
  }
});

it("net worth is the assets alone without debts", async () => {
  const { post, netWorth } = await load("net-worth");
  await post("net-worth/accounts", { name: "Conto", class: "cash" });
  await post("net-worth/balances", { month: now, balance: 150_000, accountId: 1 });
  expect(await netWorth()).toBe(150_000);
});

it("net worth counts the portfolio, at what a unit was last worth", async () => {
  for (const names of [
    ["investments", "net-worth"],
    ["net-worth", "investments"],
  ]) {
    const { post, netWorth } = await load(...names);
    await post("investments/instruments", { symbol: "TNSW" });
    const buy = { instrumentId: 1, date: "2020-01-10", kind: "buy", quantity: 10, amount: 100_000 };
    await post("investments/transactions", buy);
    expect(await netWorth()).toBe(100_000);
    await post("investments/prices", { instrumentId: 1, date: "2020-02-28", price: 120.5 });
    expect(await netWorth()).toBe(120_500);
  }
});
