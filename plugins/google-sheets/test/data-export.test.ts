import { describe, expect, it } from "vitest";
import type { Link } from "../src/schema.ts";
import { DAY, ID, keeper, mapping, SPENDING, sheet, start } from "./fake.ts";

async function instance() {
  const { state, connect } = sheet({ Spese: SPENDING, "2030-01": [] });
  const { provider, rows } = keeper();
  const { harness, send } = await start(connect, { "expenses.ingest@1": provider });
  const list = async () => ((await (await harness.request("/links")).json()) as { rows: Link[] }).rows;
  const add = (name: string, tabId: number | null = 0) =>
    send("/links", "POST", { name, spreadsheetId: ID, tabId, mapping });
  return { harness, send, list, add, rows, tab: state.tabs[0] as (typeof state.tabs)[0] };
}

describe("the connected sheets", () => {
  it("round-trip without the key, the last report or its cells, and go on where they were", async () => {
    const from = await instance();
    await from.add("Home");
    await from.add("Months", null);
    await from.send("/links", "PATCH", { id: 2, paused: true });
    const file = await from.harness.runExport();
    const common = { spreadsheetId: ID, spreadsheetTitle: "Household", mapping };
    const data = [
      {
        ...common,
        name: "Home",
        tabId: 0,
        tabTitle: "Spese",
        paused: false,
        firstMonth: "2030-01",
        lastMonth: "2030-03",
      },
      { ...common, name: "Months", tabId: null, tabTitle: "", paused: true, firstMonth: null, lastMonth: null },
    ];
    expect(file.tables).toEqual([{ name: "links", format: "json", data }]);

    const to = await instance();
    expect(await to.harness.runImport(file)).toEqual({ inserted: 2, updated: 0, skipped: 0 });
    expect(await to.list()).toMatchObject(data.map((link) => ({ ...link, syncedAt: null, report: null })));
    await to.harness.runJob("sync");
    expect(to.rows()).toHaveLength(3);
  });

  it("change nothing that is here already", async () => {
    const from = await instance();
    await from.add("Home");
    const file = await from.harness.runExport();
    const to = await instance();
    to.tab.cells = [SPENDING[0] as string[], [DAY, 1, "Fun"]];
    await to.add("HOME");
    const before = await to.list();
    expect(await to.harness.runImport(file)).toEqual({ inserted: 0, updated: 0, skipped: 1 });
    expect(await to.list()).toEqual(before);
  });

  it("are left out when they cannot be read", async () => {
    const { harness, list } = await instance();
    const file = await harness.runExport();
    const good = {
      name: "Home",
      spreadsheetId: ID,
      spreadsheetTitle: "Household",
      tabId: 0,
      tabTitle: "Spese",
      mapping,
      paused: false,
      firstMonth: "2030-01",
      lastMonth: "soon",
    };
    const bad = [
      7,
      { ...good, name: "" },
      { ...good, spreadsheetId: "https://example.org" },
      { ...good, mapping: null },
      { ...good, tabTitle: 1 },
      { ...good, tabId: -1 },
      { ...good, paused: "no" },
    ];
    const tables = [{ name: "links", format: "json" as const, data: [...bad, good] }];
    expect(await harness.runImport({ ...file, tables })).toEqual({ inserted: 1, updated: 0, skipped: 7 });
    expect(await list()).toMatchObject([{ name: "Home", firstMonth: null, lastMonth: null }]);
    expect(await harness.runImport({ ...file, tables: [] })).toEqual({ inserted: 0, updated: 0, skipped: 0 });
  });
});
