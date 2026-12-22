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

const pay = { month: "2030-01", amount: 150_000, sourceId: 1 };
/** An instance with two equal entries, a correction, and one row from each of two connectors. */
const used = async () => {
  const harness = await instance();
  await send(harness, "/sources", "POST", { name: "=Day job", kind: "work" });
  await send(harness, "/sources", "POST", { name: "Unused, so far", kind: "pension" });
  await send(harness, "/entries", "POST", pay);
  await send(harness, "/entries", "POST", pay);
  await send(harness, "/entries", "POST", { ...pay, month: "2030-02", amount: -100 });
  const ingest = harness.provided("income.ingest@1") as { ingest(batch: unknown): Promise<unknown> };
  const rows = [{ externalId: "1", month: "2030-03", source: "Flat", kind: "property", amount: 900 }];
  for (const source of ["sheet:a", "sheet:b"]) await ingest.ingest({ source, mode: "upsert", rows });
  return harness;
};
const tables = async (harness: Harness) => (await harness.runExport()).tables;
const withRows = (file: PluginExport, name: string, rows: Record<string, unknown>[]) =>
  ({ ...file, tables: [{ name, format: "csv", rows }] }) as PluginExport;

describe("the income export", () => {
  it("restores the same sources and entries in a new instance, and adds nothing twice", async () => {
    const from = await used();
    const file = await from.runExport();
    expect(file.tables.map(({ name }) => name)).toEqual(["sources", "entries"]);
    const to = await instance();
    // 3 sources and 5 entries.
    expect(await to.runImport(file)).toEqual({ inserted: 8, updated: 0, skipped: 0 });
    expect(await tables(to)).toEqual(file.tables);
    expect(to.emitted).toEqual([{ contractId: "monthly-income@1" }]);
    from.emitted.length = 0;
    expect(await from.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: 5 });
    expect(await tables(from)).toEqual(file.tables);
    expect(from.emitted).toEqual([]);
  });

  it("adds only what a used instance lacks, and leaves a source its kind", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    await send(to, "/sources", "POST", { name: "=day job", kind: "other" });
    await send(to, "/entries", "POST", pay);
    expect(await to.runImport(file)).toEqual({ inserted: 6, updated: 0, skipped: 1 });
    expect((await tables(to))[0]).toMatchObject({ rows: { 0: { name: "=day job", kind: "other" }, length: 3 } });
  });

  it("skips the rows it cannot read and keeps the rest", async () => {
    const file = await (await instance()).runExport();
    const good = { month: "2030-01", amount: 1, source: "Day job" };
    const rows = [
      good,
      { ...good, amount: 1.5 },
      { ...good, month: "2030-13" },
      { ...good, source: " " },
      { ...good, connector: "sheet:a" },
      { ...good, connector: "sheet:a", externalId: "1" },
      { ...good, connector: "sheet:a", externalId: "1", amount: 2 },
    ];
    const to = await instance();
    expect(await to.runImport(withRows(file, "entries", rows))).toEqual({ inserted: 3, updated: 0, skipped: 5 });
    // A source nobody described is of the kind that says nothing.
    expect((await tables(to))[0]).toMatchObject({ rows: [{ name: "Day job", kind: "other" }] });
    const sources = [{ name: " ", kind: "work" }, { name: "Odd", kind: "salary" }, { name: "Fine", kind: "work" }, {}];
    expect(await to.runImport(withRows(file, "sources", sources))).toMatchObject({ inserted: 1 });
  });

  it("leaves nothing of an import that fails", async () => {
    const file = await (await used()).runExport();
    const to = await instance();
    to.sql.exec(`CREATE TRIGGER income_refuse BEFORE INSERT ON income_entries
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(to.runImport(file)).rejects.toThrow();
    expect(await tables(to)).toMatchObject([{ rows: [] }, { rows: [] }]);
  });
});
