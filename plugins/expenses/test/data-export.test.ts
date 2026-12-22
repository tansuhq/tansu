import type { PluginExport } from "@tansuhq/sdk";
import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;
const open: Harness[] = [];
afterEach(() => {
  for (const harness of open.splice(0)) harness.close();
});
const instance = async () => {
  const harness = await createHarness({ dir, plugin });
  open.push(harness);
  return harness;
};
const send = (harness: Harness, path: string, method: string, body: unknown) =>
  harness.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const coffee = { date: "2030-01-15", amount: 250, categoryId: 4, merchant: "=Bar", description: "Two, please" };
const rent = { amount: 80_000, day: 31, firstMonth: "2030-01", lastMonth: null, merchant: "Landlord" };
/** An instance with edited categories, two equal rows entered by hand and two from connectors. */
const used = async () => {
  const harness = await instance();
  await send(harness, "/transactions", "POST", coffee);
  await send(harness, "/transactions", "POST", coffee);
  await send(harness, "/transactions", "POST", { ...coffee, date: "2030-02-01", amount: -100, merchant: null });
  await send(harness, "/categories", "DELETE", { id: 1, version: 1 });
  await send(harness, "/categories", "PATCH", { id: 2, version: 1, name: "Power & water", fixed: false });
  await send(harness, "/categories", "POST", { name: "Garden", fixed: true });
  const ingest = harness.provided("expenses.ingest@1") as { ingest(batch: unknown): Promise<unknown> };
  for (const source of ["sheet:a", "sheet:b"])
    await ingest.ingest({
      source,
      mode: "upsert",
      rows: [{ externalId: "1", date: "2030-03-01", precision: "month", amount: 900, category: "Garden" }],
    });
  // Dated the 15th of January 2030: one row now, one month already written.
  await send(harness, "/recurring", "POST", { ...rent, categoryId: 13 });
  return harness;
};
const tables = async (harness: Harness) => (await harness.runExport()).tables;
const withRows = (file: PluginExport, name: string, rows: Record<string, unknown>[]) =>
  ({ ...file, tables: [{ name, format: "csv", rows }] }) as PluginExport;

describe("the expenses export", () => {
  it("restores the same categories and rows in a new instance", async () => {
    const from = await used();
    const file = await from.runExport();
    expect(file.tables.map(({ name }) => name)).toEqual(["categories", "transactions", "recurring"]);
    const to = await instance();
    // 12 categories (12 starters, one removed, one added) 6 expenses and a template.
    expect(await to.runImport(file)).toEqual({ inserted: 19, updated: 0, skipped: 0 });
    expect(await tables(to)).toEqual(file.tables);
    expect(to.emitted).toEqual([{ contractId: "expense-transactions@1" }, { contractId: "monthly-expenses@1" }]);
  });

  it("adds nothing the second time, nor back into the instance it came from", async () => {
    const from = await used();
    const file = await from.runExport();
    from.emitted.length = 0;
    expect(await from.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: 7 });
    expect(await tables(from)).toEqual(file.tables);
    expect(from.emitted).toEqual([]);
  });

  it("adds only what a used instance lacks, and changes nothing it has", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    await send(to, "/transactions", "POST", coffee);
    await send(to, "/categories", "POST", { name: "garden", fixed: false });
    // Two categories are new: the renamed one and none else; Garden is there in another case.
    expect(await to.runImport(file)).toEqual({ inserted: 7, updated: 0, skipped: 1 });
    const { rows } = (await (await to.request("/categories")).json()) as {
      rows: { name: string; fixed: boolean; transactions: number }[];
    };
    expect(rows).toHaveLength(14);
    expect(rows.find(({ name }) => name === "garden")).toMatchObject({ fixed: false, transactions: 3 });
    expect(rows.find(({ name }) => name === "Restaurants and bars")?.transactions).toBe(3);
  });

  it("skips the rows it cannot read and keeps the rest", async () => {
    const file = await (await instance()).runExport();
    const good = { date: "2030-01-01", precision: "day", amount: 1, category: "Food" };
    const rows = [
      good,
      { ...good, amount: 1.5 },
      { ...good, date: "2030-02-30" },
      { ...good, source: "sheet:a" },
      { ...good, source: "sheet:a", externalId: "1" },
      { ...good, source: "sheet:a", externalId: "1", amount: 2 },
    ];
    const to = await instance();
    // Without categories in the file the starter set stays; Food is new.
    expect(await to.runImport(withRows(file, "transactions", rows))).toEqual({ inserted: 3, updated: 0, skipped: 4 });
    expect((await tables(to))[0]).toMatchObject({ rows: { length: 13 } });
    const categories = [{ name: " " }, { name: "Odd", fixed: "yes" }, { name: "Fine", fixed: true }];
    expect(await to.runImport(withRows(file, "categories", categories))).toMatchObject({ inserted: 1 });
  });

  it("writes the months since the export, and skips a template it cannot read", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    to.clock.set("2030-03-02T09:00:00Z");
    await to.runImport(file);
    const landlord = () =>
      to.sql.all("SELECT date FROM expenses_transactions WHERE merchant = 'Landlord' ORDER BY date");
    expect(landlord()).toEqual([{ date: "2030-01-31" }, { date: "2030-02-28" }, { date: "2030-03-31" }]);

    const good = { ...rent, category: "Garden", description: null, months: "2030-01" };
    const bad = [
      { ...good, day: 32 },
      { ...good, firstMonth: "2030" },
      { ...good, lastMonth: "2029-12" },
      { ...good, months: "January" },
      { ...good, months: null },
      { ...good, amount: "1" },
    ];
    expect(await to.runImport(withRows(file, "recurring", [...bad, good]))).toEqual({
      inserted: 0,
      updated: 0,
      skipped: 7,
    });
  });

  it("leaves the starter set when an import into a new instance fails", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    to.sql.exec(`CREATE TRIGGER expenses_refuse BEFORE INSERT ON expenses_transactions
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(to.runImport(file)).rejects.toThrow();
    const [categories] = await tables(to);
    expect(categories).toMatchObject({ rows: { length: 12, 0: { name: "Housing" } } });
  });
});
