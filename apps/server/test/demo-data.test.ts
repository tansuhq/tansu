import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { PluginDefinition } from "@tansuhq/sdk";
import { createHarness } from "@tansuhq/sdk/testing";
import { describe, expect, it } from "vitest";

// The demo household goes in through the plugins' own imports, so a scratch
// instance fills with one upload.

const root = join(import.meta.dirname, "../../..");
// By path: the plugin is no dependency of the server's TypeScript project.
const pluginAt = async (dir: string) =>
  ((await import(join(dir, "src/index.ts"))) as { default: PluginDefinition }).default;
const cli = (...args: string[]) =>
  spawnSync(process.execPath, [join(root, "scripts/demo-data/cli.mjs"), "--today", "2030-07-15", ...args], {
    encoding: "utf8",
  });

describe("the demo household", () => {
  it("imports into the expenses plugin with no skipped rows, and adds nothing twice", async () => {
    const file = JSON.parse(cli("--plugin", "expenses").stdout);
    const dir = join(root, "plugins/expenses");
    const harness = await createHarness({ dir, plugin: await pluginAt(dir) });
    const [names, rows] = file.tables.map(({ rows }: { rows: unknown[] }) => rows.length);
    expect(names).toBeGreaterThan(1);
    expect(rows).toBeGreaterThan(1000);
    expect(await harness.runImport(file)).toEqual({ inserted: names + rows, updated: 0, skipped: 0 });
    expect(await harness.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: rows });
    harness.close();
  });

  it("imports into the income plugin, sources with their kind included", async () => {
    const file = JSON.parse(cli("--plugin", "income").stdout);
    const dir = join(root, "plugins/income");
    const harness = await createHarness({ dir, plugin: await pluginAt(dir) });
    const [sources, entries] = file.tables.map(({ rows }: { rows: unknown[] }) => rows.length);
    expect(sources).toBeGreaterThan(1);
    expect(await harness.runImport(file)).toEqual({ inserted: sources + entries, updated: 0, skipped: 0 });
    expect(await harness.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: entries });
    harness.close();
  });

  it("imports into the net-worth plugin, accounts with their class included", async () => {
    const file = JSON.parse(cli("--plugin", "net-worth").stdout);
    const dir = join(root, "plugins/net-worth");
    const harness = await createHarness({ dir, plugin: await pluginAt(dir) });
    const [accounts, balances] = file.tables.map(({ rows }: { rows: unknown[] }) => rows.length);
    expect(accounts).toBe(6);
    expect(await harness.runImport(file)).toEqual({ inserted: accounts + balances, updated: 0, skipped: 0 });
    expect(await harness.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: balances });
    harness.close();
  });

  it("imports into the debts plugin, with the loans' terms", async () => {
    const file = JSON.parse(cli("--plugin", "debts").stdout);
    const dir = join(root, "plugins/debts");
    const harness = await createHarness({ dir, plugin: await pluginAt(dir) });
    expect(await harness.runImport(file)).toEqual({ inserted: 2, updated: 0, skipped: 0 });
    expect(await harness.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: 0 });
    expect(harness.sql.all("SELECT principal FROM debts_liabilities WHERE principal IS NULL")).toEqual([]);
    harness.close();
  });

  it("imports into the investments plugin, and every purchase is covered by a price", async () => {
    const file = JSON.parse(cli("--plugin", "investments").stdout);
    const dir = join(root, "plugins/investments");
    const harness = await createHarness({ dir, plugin: await pluginAt(dir), now: "2030-07-15T12:00:00Z" });
    const [instruments, trades, prices] = file.tables.map(({ rows }: { rows: unknown[] }) => rows.length);
    expect(instruments).toBe(2);
    expect(await harness.runImport(file)).toEqual({ inserted: 2 + trades + prices, updated: 0, skipped: 0 });
    expect(await harness.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: trades + prices });
    const { rows } = (await (await harness.request("/holdings")).json()) as { rows: { note: string | null }[] };
    expect(rows).toMatchObject([
      { note: null, priceDate: "2030-07-10" },
      { note: null, priceDate: "2030-07-10" },
    ]);
    harness.close();
  });

  it("refuses a plugin it has no file for", () => {
    const { status, stderr } = cli("--plugin", "weather");
    expect(status).toBe(1);
    expect(stderr).toContain("--plugin is one of expenses, income");
  });
});
