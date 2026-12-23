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
const post = async (harness: Harness, path: string, body: unknown) =>
  expect((await caller(() => harness).send(path, "POST", body)).status).toBe(201);

const world = { symbol: "TNSW", exchange: "XETR", name: "=World, all", isin: "XX0000000011" };
const buy = { instrumentId: 1, date: "2030-02-10", kind: "buy", quantity: 1.25, amount: 12_500, fees: 100 };
/** An instance with two instruments, the same purchase made twice, a price, and what two connectors brought. */
const used = async () => {
  const harness = await instance();
  await post(harness, "/instruments", world);
  await post(harness, "/instruments", { symbol: "TNSB" });
  await post(harness, "/transactions", buy);
  await post(harness, "/transactions", buy);
  await post(harness, "/transactions", { ...buy, date: "2030-03-10", kind: "dividend", quantity: null, fees: null });
  await post(harness, "/prices", { instrumentId: 1, date: "2030-05-31", price: 101.2345 });
  const ingest = harness.provided("investments.ingest@1") as { ingest(batch: unknown): Promise<unknown> };
  const { instrumentId: _id, ...row } = buy;
  const rows = [{ ...row, externalId: "1", instrument: { symbol: "TNSB" } }];
  for (const source of ["csv:a", "csv:b"]) await ingest.ingest({ source, mode: "upsert", rows });
  return harness;
};
const tables = async (harness: Harness) => (await harness.runExport()).tables;
const withRows = (file: PluginExport, name: string, rows: Record<string, unknown>[]) =>
  ({ ...file, tables: [{ name, format: "csv", rows }] }) as PluginExport;

describe("the investments export", () => {
  it("restores the same portfolio in a new instance, and adds nothing twice", async () => {
    const from = await used();
    const file = await from.runExport();
    expect(file.tables).toMatchObject([
      { name: "instruments", rows: [world, { symbol: "TNSB", exchange: null, name: "TNSB", isin: null }] },
      { name: "transactions", rows: { 0: { date: "2030-02-10", kind: "buy", symbol: "TNSW" }, length: 5 } },
      { name: "prices", rows: [{ date: "2030-05-31", symbol: "TNSW", exchange: "XETR", price: 101.2345 }] },
    ]);
    const to = await instance();
    // 2 instruments, 5 transactions and a price.
    expect(await to.runImport(file)).toEqual({ inserted: 8, updated: 0, skipped: 0 });
    expect(await tables(to)).toEqual(file.tables);
    expect(to.emitted).toEqual([{ contractId: "asset-balances@1" }]);
    from.emitted.length = 0;
    expect(await from.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: 6 });
    expect(await tables(from)).toEqual(file.tables);
    expect(from.emitted).toEqual([]);
  });

  it("adds only what a used instance lacks, and changes neither a name nor a price", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    await post(to, "/instruments", { ...world, name: "Mine", isin: null });
    await post(to, "/transactions", buy);
    await post(to, "/prices", { instrumentId: 1, date: "2030-05-31", price: 7 });
    // One of the two equal purchases is here already.
    expect(await to.runImport(file)).toEqual({ inserted: 5, updated: 0, skipped: 2 });
    const [instruments, transactions, prices] = await tables(to);
    expect(instruments).toMatchObject({ rows: [{ symbol: "TNSW", name: "Mine", isin: null }, { symbol: "TNSB" }] });
    expect(transactions).toMatchObject({ rows: { length: 5 } });
    expect(prices).toMatchObject({ rows: [{ price: 7 }] });
  });

  it("skips the rows it cannot read and keeps the rest", async () => {
    const file = await (await instance()).runExport();
    const good = { date: "2030-01-10", kind: "buy", symbol: "tnsw", exchange: null, quantity: 1, amount: 100 };
    const marked = { ...good, connector: "csv:a", externalId: "1" };
    const rows = [
      good,
      marked,
      { ...marked, amount: 5 },
      { ...good, connector: "csv:a" },
      { ...good, date: "2030-02-30" },
      { ...good, quantity: 0 },
      { ...good, amount: 0.5 },
      { ...good, symbol: null },
    ];
    const to = await instance();
    expect(await to.runImport(withRows(file, "transactions", rows))).toEqual({ inserted: 3, updated: 0, skipped: 6 });

    const price = { date: "2030-01-10", symbol: "TNSW", exchange: "XETR", price: 5 };
    const priced = [price, { ...price, price: 6 }, { ...price, price: 0 }, { ...price, date: "x" }, { price: 5 }];
    expect(await to.runImport(withRows(file, "prices", priced))).toEqual({ inserted: 2, updated: 0, skipped: 4 });

    const named = [{ symbol: "TNSX", name: " " }, { symbol: "TNSY", name: "x".repeat(101) }, { name: "Nothing" }];
    expect(await to.runImport(withRows(file, "instruments", named))).toMatchObject({ inserted: 1 });
    expect((await tables(to))[0]).toMatchObject({
      rows: [{ symbol: "TNSW", exchange: null }, { symbol: "TNSW", exchange: "XETR" }, { name: "TNSX" }],
    });
  });

  it("leaves nothing of an import that fails", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    to.sql.exec(`CREATE TRIGGER investments_refuse BEFORE INSERT ON investments_prices
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(to.runImport(file)).rejects.toThrow();
    expect(await tables(to)).toMatchObject([{ rows: [] }, { rows: [] }, { rows: [] }]);
  });
});
