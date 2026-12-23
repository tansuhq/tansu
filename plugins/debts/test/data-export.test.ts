import type { PluginExport } from "@tansuhq/sdk";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { caller, start } from "./helpers.ts";

const open: Harness[] = [];
afterEach(() => {
  for (const harness of open.splice(0)) harness.close();
});
const instance = async () => {
  const harness = await start();
  open.push(harness);
  return harness;
};
const send = (harness: Harness, path: string, method: string, body: unknown) =>
  caller(() => harness).send(path, method, body);

const terms = { principal: 1_200_000, rate: 0.0325, instalments: 120, firstMonth: "2030-04" };
const noTerms = { principal: null, rate: null, instalments: null, firstMonth: null };
const june = { month: "2030-06", balance: 900, liabilityId: 2 };
/** An instance with a loan, a card with statements by hand, and an imported schedule from each of two connectors. */
const used = async () => {
  const harness = await instance();
  await send(harness, "/liabilities", "POST", { name: "=Van", kind: "loan", ...terms });
  await send(harness, "/liabilities", "POST", { name: "Card, blue", kind: "credit" });
  await send(harness, "/balances", "POST", { ...june, payment: 50, interest: 3 });
  await send(harness, "/balances", "POST", { ...june, month: "2030-05", balance: 0 });
  const ingest = harness.provided("debts.ingest@1") as { ingest(batch: unknown): Promise<unknown> };
  // A month ahead, as an imported schedule has.
  const rows = [{ externalId: "1", month: "2031-06", liability: "Home", kind: "mortgage", balance: 900, payment: 5 }];
  for (const source of ["sheet:a", "sheet:b"]) await ingest.ingest({ source, mode: "upsert", rows });
  return harness;
};
const tables = async (harness: Harness) => (await harness.runExport()).tables;
const withRows = (file: PluginExport, name: string, rows: Record<string, unknown>[]) =>
  ({ ...file, tables: [{ name, format: "csv", rows }] }) as PluginExport;

describe("the debts export", () => {
  it("restores the same debts and balances in a new instance, and adds nothing twice", async () => {
    const from = await used();
    const file = await from.runExport();
    expect(file.tables.map(({ name }) => name)).toEqual(["liabilities", "balances"]);
    expect(file.tables[0]).toMatchObject({
      rows: [
        { name: "=Van", kind: "loan", ...terms },
        { name: "Card, blue", kind: "credit", ...noTerms },
        { name: "Home", kind: "mortgage", ...noTerms },
      ],
    });
    const to = await instance();
    // 3 debts and 4 balances.
    expect(await to.runImport(file)).toEqual({ inserted: 7, updated: 0, skipped: 0 });
    expect(await tables(to)).toEqual(file.tables);
    expect(to.emitted).toEqual([{ contractId: "liabilities@1" }]);
    from.emitted.length = 0;
    expect(await from.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: 4 });
    expect(await tables(from)).toEqual(file.tables);
    expect(from.emitted).toEqual([]);
  });

  it("adds only what a used instance lacks, and changes neither its terms nor its balance", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    await send(to, "/liabilities", "POST", { name: "=VAN", kind: "other", ...terms, rate: 0 });
    await send(to, "/liabilities", "POST", { name: "card, blue", kind: "credit" });
    await send(to, "/balances", "POST", { ...june, balance: 7 });
    expect(await to.runImport(file)).toEqual({ inserted: 4, updated: 0, skipped: 1 });
    const [liabilities, balances] = await tables(to);
    expect(liabilities).toMatchObject({ rows: { 0: { name: "=VAN", kind: "other", rate: 0 }, length: 3 } });
    expect(balances).toMatchObject({ rows: { 1: { month: "2030-06", balance: 7, payment: null }, length: 4 } });
  });

  it("skips the rows it cannot read and keeps the rest", async () => {
    const file = await (await instance()).runExport();
    const good = { month: "2030-01", balance: 1, liability: "Card" };
    const rows = [
      good,
      // The same debt and month again.
      { ...good, balance: 2 },
      { ...good, month: "2030-02", balance: -1 },
      { ...good, month: "2030-13" },
      { ...good, month: "2030-03", payment: "much" },
      { ...good, liability: " " },
      { ...good, connector: "sheet:a" },
      { ...good, connector: "sheet:a", externalId: "1" },
      { ...good, connector: "sheet:a", externalId: "1", balance: 2 },
    ];
    const to = await instance();
    expect(await to.runImport(withRows(file, "balances", rows))).toEqual({ inserted: 3, updated: 0, skipped: 7 });
    // A debt nobody described is of the kind that says nothing.
    expect((await tables(to))[0]).toMatchObject({ rows: [{ name: "Card", kind: "other", ...noTerms }] });
    const fine = { name: "Fine", kind: "loan", ...terms };
    const liabilities = [
      { ...fine, name: " " },
      { ...fine, name: "Odd", kind: "overdraft" },
      { ...fine, name: "Half", rate: null },
      { ...fine, name: "Endless", instalments: 0 },
      fine,
      {},
    ];
    expect(await to.runImport(withRows(file, "liabilities", liabilities))).toMatchObject({ inserted: 1 });
  });

  it("leaves nothing of an import that fails", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    to.sql.exec(`CREATE TRIGGER debts_refuse BEFORE INSERT ON debts_balances
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(to.runImport(file)).rejects.toThrow();
    expect(await tables(to)).toMatchObject([{ rows: [] }, { rows: [] }]);
  });
});
