import { describe, expect, it } from "vitest";
import {
  checkExportTables,
  checkPluginExport,
  ImportRefusedError,
  type PluginExport,
  runExport,
  runImport,
  toCsv,
} from "../src/data-export.ts";

// A plugin's data export and import (M2-11).

const signal = new AbortController().signal;
const file: PluginExport = {
  format: "tansu-plugin-export",
  version: 1,
  plugin: "goals",
  pluginVersion: "1.2.0",
  exportedAt: "2026-06-01T00:00:00.000Z",
  tables: [{ name: "goals", format: "csv", rows: [{ id: 1, title: "Bike" }] }],
};

describe("checkExportTables", () => {
  it("keeps csv rows and a json copy of the data", () => {
    const data = { nested: { a: [1, 2] }, when: new Date("2026-06-01T00:00:00.000Z") };
    expect(
      checkExportTables("goals", [
        { name: "goals", format: "csv", rows: [{ id: 1, done: false, note: null }] },
        { name: "rules_v2", format: "json", data },
      ]),
    ).toEqual([
      { name: "goals", format: "csv", rows: [{ id: 1, done: false, note: null }] },
      { name: "rules_v2", format: "json", data: { nested: { a: [1, 2] }, when: "2026-06-01T00:00:00.000Z" } },
    ]);
  });

  it("names the plugin and the table on every problem", () => {
    const cases: [unknown, RegExp][] = [
      [{}, /goals: exportData must return a list of tables/],
      [[{ name: "Goals", format: "csv", rows: [] }], /goals: export table Goals: the name/],
      [[null], /export table #0: the name/],
      [
        [
          { name: "a", format: "csv", rows: [] },
          { name: "a", format: "json", data: 1 },
        ],
        /table a: the name is used twice/,
      ],
      [[{ name: "a", format: "json" }], /a json table needs data/],
      [[{ name: "a", format: "xml", rows: [] }], /the format must be csv or json/],
      [[{ name: "a", format: "csv" }], /a csv table needs rows/],
      [[{ name: "a", format: "csv", rows: [[1]] }], /every row must be an object/],
      [[{ name: "a", format: "csv", rows: [{ x: { y: 1 } }] }], /a csv cell must be/],
      [[{ name: "a", format: "csv", rows: [{ x: Number.NaN }] }], /a csv cell must be/],
    ];
    for (const [value, error] of cases) expect(() => checkExportTables("goals", value)).toThrow(error);
  });
});

describe("checkPluginExport", () => {
  it("accepts an export and lists every field that is not one", () => {
    expect(checkPluginExport(file)).toEqual({ ok: true, data: file });
    expect(checkPluginExport(null)).toEqual({
      ok: false,
      fields: {
        format: "invalid",
        version: "invalid",
        plugin: "invalid",
        pluginVersion: "invalid",
        exportedAt: "invalid",
        tables: "invalid",
      },
    });
    expect(checkPluginExport({ ...file, tables: [{ name: "x", format: "csv" }] })).toEqual({
      ok: false,
      fields: { tables: "invalid" },
    });
  });
});

describe("toCsv", () => {
  it("writes RFC 4180 with every column, quoting what needs it", () => {
    expect(
      toCsv([
        { id: 1, name: 'Say "hi", then go' },
        { id: 2, note: "two\nlines", done: true },
        { id: 3, name: null },
      ]),
    ).toBe('id,name,note,done\r\n1,"Say ""hi"", then go",,\r\n2,,"two\nlines",true\r\n3,,,\r\n');
    expect(toCsv([])).toBe("\r\n");
  });

  it("turns a string a spreadsheet would run into text, and leaves numbers alone", () => {
    expect(toCsv([{ a: "=SUM(A1)", b: "+1", c: "-2", d: "@x", e: -2500, f: "\tx" }])).toBe(
      "a,b,c,d,e,f\r\n'=SUM(A1),'+1,'-2,'@x,-2500,'\tx\r\n",
    );
  });
});

describe("runExport and runImport", () => {
  it("wrap the checked tables and hand an import its own plugin's file", async () => {
    const now = new Date("2026-06-01T00:00:00.000Z");
    expect(await runExport(async () => file.tables, { id: "goals", version: "1.2.0" }, { signal, now })).toEqual(file);
    expect(
      await runImport(async (data) => ({ inserted: data.tables.length, updated: 0, skipped: 0 }), "goals", file, {
        signal,
      }),
    ).toEqual({
      inserted: 1,
      updated: 0,
      skipped: 0,
    });
  });

  it("refuse a file that is not an export, or another plugin's", async () => {
    const handler = () => ({ inserted: 0, updated: 0, skipped: 0 });
    const wrong = await runImport(handler, "budget", file, { signal }).catch((error: unknown) => error);
    expect(wrong).toBeInstanceOf(ImportRefusedError);
    expect(wrong).toMatchObject({ code: "wrong_plugin", fields: undefined });
    const invalid = await runImport(handler, "goals", { format: "zip" }, { signal }).catch((error: unknown) => error);
    expect(invalid).toMatchObject({ code: "validation", fields: { format: "invalid" } });
  });
});
