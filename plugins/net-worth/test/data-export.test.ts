import type { PluginExport } from "@tansuhq/sdk";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { caller, start } from "./helpers.ts";

const open: Harness[] = [];
afterEach(() => {
  for (const harness of open.splice(0)) harness.close();
});
const instance = async () => {
  const harness = await start({ now: "2030-06-15T12:00:00Z" });
  open.push(harness);
  return harness;
};
const send = (harness: Harness, path: string, method: string, body: unknown) =>
  caller(() => harness).send(path, method, body);

const conto = { month: "2030-01", balance: 150_000, accountId: 1 };
/** An instance with balances by hand, one marked account, and one row from each of two connectors. */
const used = async () => {
  const harness = await instance();
  await send(harness, "/accounts", "POST", { name: "=Conto", class: "cash" });
  await send(harness, "/accounts", "POST", {
    ...{ name: "Fund, locked", class: "investments", liquid: false, elsewhereFrom: "2030-04" },
  });
  await send(harness, "/balances", "POST", conto);
  await send(harness, "/balances", "POST", { ...conto, month: "2030-02", balance: 0 });
  await send(harness, "/balances", "POST", { ...conto, accountId: 2, costBasis: 90 });
  const ingest = harness.provided("asset-balances.ingest@1") as { ingest(batch: unknown): Promise<unknown> };
  const rows = [{ externalId: "1", month: "2030-01", account: "=conto", class: "cash", balance: 900 }];
  for (const source of ["sheet:a", "sheet:b"]) await ingest.ingest({ source, mode: "upsert", rows });
  return harness;
};
const tables = async (harness: Harness) => (await harness.runExport()).tables;
const withRows = (file: PluginExport, name: string, rows: Record<string, unknown>[]) =>
  ({ ...file, tables: [{ name, format: "csv", rows }] }) as PluginExport;

describe("the net-worth export", () => {
  it("restores the same accounts and balances in a new instance, and adds nothing twice", async () => {
    const from = await used();
    const file = await from.runExport();
    expect(file.tables.map(({ name }) => name)).toEqual(["accounts", "balances"]);
    expect(file.tables[0]).toMatchObject({
      rows: [
        { name: "=Conto", class: "cash", liquid: true, elsewhereFrom: null },
        { name: "Fund, locked", class: "investments", liquid: false, elsewhereFrom: "2030-04" },
      ],
    });
    const to = await instance();
    // 2 accounts and 5 balances.
    expect(await to.runImport(file)).toEqual({ inserted: 7, updated: 0, skipped: 0 });
    expect(await tables(to)).toEqual(file.tables);
    expect(to.emitted).toEqual([{ contractId: "asset-balances@1" }]);
    from.emitted.length = 0;
    expect(await from.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: 5 });
    expect(await tables(from)).toEqual(file.tables);
    expect(from.emitted).toEqual([]);
  });

  it("adds only what a used instance lacks, and changes neither its account nor its balance", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    await send(to, "/accounts", "POST", { name: "=CONTO", class: "other" });
    await send(to, "/balances", "POST", { ...conto, balance: 7 });
    expect(await to.runImport(file)).toEqual({ inserted: 5, updated: 0, skipped: 1 });
    const [accounts, balances] = await tables(to);
    expect(accounts).toMatchObject({ rows: { 0: { name: "=CONTO", class: "other", liquid: false }, length: 2 } });
    expect(balances).toMatchObject({ rows: { 0: { month: "2030-01", balance: 7 }, length: 5 } });
  });

  it("skips the rows it cannot read and keeps the rest", async () => {
    const file = await (await instance()).runExport();
    const good = { month: "2030-01", balance: 1, account: "Conto" };
    const rows = [
      good,
      // The same account and month again.
      { ...good, balance: 2 },
      { ...good, month: "2030-02", balance: -1 },
      { ...good, month: "2030-13" },
      { ...good, month: "2030-03", costBasis: "much" },
      { ...good, account: " " },
      { ...good, connector: "sheet:a" },
      { ...good, connector: "sheet:a", externalId: "1" },
      { ...good, connector: "sheet:a", externalId: "1", balance: 2 },
    ];
    const to = await instance();
    expect(await to.runImport(withRows(file, "balances", rows))).toEqual({ inserted: 3, updated: 0, skipped: 7 });
    // An account nobody described is of the class that says nothing.
    expect((await tables(to))[0]).toMatchObject({ rows: [{ name: "Conto", class: "other", liquid: false }] });
    const fine = { name: "Fine", class: "cash", liquid: true };
    const accounts = [
      { ...fine, name: " " },
      { ...fine, name: "Odd", class: "crypto" },
      { ...fine, name: "Vague", liquid: "yes" },
      { ...fine, name: "Later", elsewhereFrom: "soon" },
      fine,
      {},
    ];
    expect(await to.runImport(withRows(file, "accounts", accounts))).toMatchObject({ inserted: 1 });
  });

  it("leaves nothing of an import that fails", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    to.sql.exec(`CREATE TRIGGER net_worth_refuse BEFORE INSERT ON net_worth_balances
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(to.runImport(file)).rejects.toThrow();
    expect(await tables(to)).toMatchObject([{ rows: [] }, { rows: [] }]);
  });
});
