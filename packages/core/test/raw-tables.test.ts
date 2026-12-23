import { checkTool, type ExportHandler, runTool } from "@tansuhq/sdk";
import { describe, expect, it } from "vitest";
import type { LoadedPlugin } from "../src/index.ts";
import { servedTools } from "../src/index.ts";

const plugin = (pluginId: string, exporter: ExportHandler | null, state: LoadedPlugin["state"] = "ready") =>
  ({ pluginId, state, registrations: { mcpTools: [], exporter } }) as unknown as LoadedPlugin;
const rows = Array.from({ length: 250 }, (_, index) => ({ date: "2026-01-01", amount: index }));
const plugins = [
  plugin("expenses", () => [
    { name: "transactions", format: "csv", rows },
    { name: "categories", format: "csv", rows: [{ name: "Food" }, { name: "Home", fixed: true }] },
  ]),
  plugin("sheets", () => [
    { name: "links", format: "json", data: [{ name: "Tab", mapping: { date: 1 } }] },
    { name: "options", format: "json", data: "plain" },
  ]),
  plugin("silent", null),
  plugin("broken", () => {
    throw new Error("disk");
  }),
  plugin("off", () => [{ name: "hidden", format: "csv", rows: [] }], "disabled"),
];

function call(name: string, input: unknown) {
  const served = servedTools(plugins).find((tool) => tool.name === name);
  if (!served) throw new Error(`no tool ${name}`);
  return runTool(served.tool, input, { signal: AbortSignal.timeout(1000) });
}
const page = (input: object) => call("tansu_table", { plugin: "expenses", table: "transactions", ...input });

describe("the raw tables", () => {
  it("follow the rules of every tool", () => {
    for (const { tool } of servedTools(plugins)) expect(() => checkTool(tool)).not.toThrow();
  });

  it("are listed with their columns and rows, and a plugin that fails is named", async () => {
    expect(await call("tansu_tables", {})).toMatchObject({
      value: {
        tables: [
          { plugin: "expenses", table: "transactions", columns: ["date", "amount"], rows: 250 },
          { plugin: "expenses", table: "categories", columns: ["name", "fixed"], rows: 2 },
          { plugin: "sheets", table: "links", columns: ["name", "mapping"], rows: 1 },
          { plugin: "sheets", table: "options", columns: ["value"], rows: 1 },
        ],
        failed: ["broken"],
      },
    });
  });

  it("are read a page at a time", async () => {
    expect(await page({})).toMatchObject({ value: { total: 250, next: 100, rows: rows.slice(0, 100) } });
    expect(await page({ offset: 200 })).toMatchObject({ value: { total: 250, next: null, rows: rows.slice(200) } });
    expect(await page({ offset: 150, limit: 100 })).toMatchObject({ value: { next: null } });
    expect(await page({ offset: 900 })).toMatchObject({ value: { total: 250, next: null, rows: [] } });
    expect(await page({ limit: 501 })).toMatchObject({ code: "invalid_input" });
    expect(await call("tansu_table", { plugin: "sheets", table: "links" })).toMatchObject({
      value: { rows: [{ name: "Tab", mapping: { date: 1 } }] },
    });
  });

  it("refuse what is not there, saying what is", async () => {
    for (const id of ["silent", "off", "core", "tansu"])
      expect(await page({ plugin: id })).toMatchObject({
        code: "refused",
        message: `no plugin "${id}" has tables: expenses, sheets, broken`,
      });
    expect(await page({ table: "settings" })).toMatchObject({
      code: "refused",
      message: 'expenses has no table "settings": transactions, categories',
    });
    expect(await page({ plugin: "broken" })).toMatchObject({ code: "failed" });
  });
});
