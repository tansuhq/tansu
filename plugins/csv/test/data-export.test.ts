import { describe, expect, it } from "vitest";
import { keeper, mapping, start } from "./helpers.ts";

async function instance(names: string[]) {
  const { harness } = await start({ "expenses.ingest@1": keeper().provider });
  for (const name of names)
    await harness.request("/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, mapping, fileName: `${name}.csv` }),
    });
  const list = async () => ((await (await harness.request("/sources")).json()) as { rows: object[] }).rows;
  return { harness, list };
}

describe("the import history", () => {
  it("round-trips, and changes no import this instance has", async () => {
    const from = await instance(["Bank", "Card"]);
    const file = await from.harness.runExport();
    expect(file.tables).toEqual([
      {
        name: "imports",
        format: "json",
        data: ["Bank", "Card"].map((name) => ({
          name,
          mapping,
          fileName: `${name}.csv`,
          importedAt: "2030-01-15T09:30:00.000Z",
          rowCount: 0,
        })),
      },
    ]);
    const to = await instance([]);
    expect(await to.harness.runImport(file)).toEqual({ inserted: 2, updated: 0, skipped: 0 });
    expect(await to.list()).toEqual(await from.list());

    const used = await instance(["BANK"]);
    expect(await used.harness.runImport(file)).toEqual({ inserted: 1, updated: 0, skipped: 1 });
    expect(await used.list()).toMatchObject([{ name: "BANK", fileName: "BANK.csv" }, { name: "Card" }]);
  });

  it("leaves out what it cannot read", async () => {
    const { harness, list } = await instance([]);
    const file = await harness.runExport();
    const good = { name: "Bank", mapping, fileName: "a.csv", importedAt: "2030-01-15T09:30:00.000Z", rowCount: 0 };
    const bad = [
      null,
      { ...good, name: " " },
      { ...good, mapping: {} },
      { ...good, fileName: 3 },
      { ...good, importedAt: "once" },
      { ...good, rowCount: -1 },
    ];
    const tables = [{ name: "imports", format: "json" as const, data: [...bad, good] }];
    expect(await harness.runImport({ ...file, tables })).toEqual({ inserted: 1, updated: 0, skipped: 6 });
    expect(await list()).toHaveLength(1);
    expect(await harness.runImport({ ...file, tables: [] })).toEqual({ inserted: 0, updated: 0, skipped: 0 });
  });
});
