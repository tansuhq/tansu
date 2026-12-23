import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, readMigrations } from "@tansuhq/adapter-node";
import {
  type ApiEnv,
  CORE_MIGRATIONS_OWNER,
  type DiscoveredPlugin,
  loadPlugins,
  runMigrations,
  servedTools,
} from "@tansuhq/core";
import { runTool } from "@tansuhq/sdk";
import { sql } from "drizzle-orm";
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
    host,
    adapter,
    get: async (path: string) => (await app.request(`/p/${path}`)).json(),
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

it("the independence plugin simulates a life from what the finance plugins know and the Italian rules", async () => {
  const { host, post, get } = await load("expenses", "income", "debts", "net-worth", "country-it", "fi");
  const year = Number(now.slice(0, 4));
  const month = `${year - 1}-06`;
  await post("expenses/transactions", { date: `${month}-15`, amount: 150_000, categoryId: 1 });
  await post("net-worth/accounts", { name: "Conto", class: "cash" });
  await post("net-worth/accounts", { name: "Titoli", class: "investments", liquid: true });
  await post("net-worth/balances", { month: now, balance: 1_000_000, accountId: 1 });
  await post("net-worth/balances", { month: now, balance: 30_000_000, accountId: 2 });
  await host.setConfig("country-it", {
    birthMonth: `${year - 60}-01`,
    contributions: 20_000_000,
    contributionsAt: `${year - 1}-12`,
    weeks: 1500,
    yearlySalary: 3_000_000,
  });
  await host.setConfig("fi", { workEnds: `${year + 2}-12`, simulationEnds: `${year + 20}-12` });
  const answer = (await get("fi/simulation")) as {
    problems: unknown[];
    missing: unknown[];
    kpis: { investable: number };
    simulation: { months: { month: string; sources: { pension: number; investments: number } | null }[] };
  };
  expect(answer).toMatchObject({ problems: [], missing: [], kpis: { investable: 31_000_000 } });
  const paid = (at: string) => answer.simulation.months.find((row) => row.month === at)?.sources;
  expect(paid(`${year + 4}-01`)).toMatchObject({ pension: 0 });
  expect(paid(`${year + 4}-01`)?.investments).toBeGreaterThan(0);
  expect(paid(`${year + 12}-01`)?.pension).toBeGreaterThan(0);
});

it("an assistant's raw tables show no secret of a connector and no table of the core", async () => {
  const { host, adapter, post } = await load("google-sheets", "expenses");
  await host.setConfig("google-sheets", { serviceAccountKey: "synthetic-key" });
  await adapter.db.run(
    sql`INSERT INTO google_sheets_bridges (spreadsheet_id, url, secret, next_secret)
        VALUES ('sheet-1', 'https://script.google.com/macros/s/x/exec', 'synthetic-secret', 'synthetic-next')`,
  );
  await post("expenses/transactions", { date: `${now}-01`, amount: 1_234, categoryId: 1 });
  const tools = servedTools(host.plugins);
  const call = async (name: string, input: object) => {
    const tool = tools.find((served) => served.name === name)?.tool;
    const answer = tool && (await runTool(tool, input, { signal: AbortSignal.timeout(5000) }));
    if (!answer?.ok) throw new Error(`${name}: ${answer?.message}`);
    return answer;
  };
  const { value } = await call("tansu_tables", {});
  const tables = value.tables as { plugin: string; table: string }[];
  expect(tables.map(({ plugin, table }) => `${plugin}/${table}`).sort()).toEqual([
    "expenses/categories",
    "expenses/recurring",
    "expenses/transactions",
    "google-sheets/links",
  ]);
  const pages = await Promise.all(tables.map(({ plugin, table }) => call("tansu_table", { plugin, table })));
  const everything = pages.map(({ text }) => text).join();
  expect(everything).toContain("1234");
  expect(everything).not.toContain("synthetic");
});
