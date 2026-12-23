import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { InvestmentKindSchema } from "@tansuhq/contracts";
import type { Harness } from "@tansuhq/sdk/testing";
import {
  type BlockSpec,
  chartDataSchema,
  KpiDataSchema,
  OptionsDataSchema,
  resolveSpec,
  rowForm,
  TableDataSchema,
} from "@tansuhq/ui/spec";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import it_ from "../locales/it.json" with { type: "json" };
import { start } from "./helpers.ts";

const dir = new URL("..", import.meta.url).pathname;
const read = (path: string) => JSON.parse(readFileSync(join(dir, path), "utf8"));
type Entry = { id: string; spec: string };
const manifest = read("package.json") as { tansu: { ui: { pages: Entry[]; widgets: Entry[] } } };
const { pages, widgets } = manifest.tansu.ui;

const resolved = (kind: "page" | "widget", file: string) => {
  const result = resolveSpec(kind, file, read);
  if (!result.ok) throw new Error(result.reason);
  return result.spec;
};
const blocksOf = (file: string): BlockSpec[] => {
  const spec = resolved("page", file);
  return spec.type === "page" ? spec.blocks.map(({ block }) => block) : [];
};
const allBlocks = () => [
  ...pages.flatMap(({ spec }) => blocksOf(spec)),
  ...widgets.map(({ spec }) => resolved("widget", spec) as BlockSpec),
];

const buy = { instrumentId: 1, date: "2030-02-10", kind: "buy", quantity: 10, amount: 100_000, fees: 500 };

let harness: Harness;
beforeEach(async () => {
  harness = await start({ now: "2030-03-10T12:00:00Z" });
});
afterEach(() => harness.close());

/** A block's data as the shell asks for it, with every filter unset or a period of 2030. */
async function load(block: BlockSpec, filters: Record<string, string>) {
  if (block.type === "form") return null;
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(block.data.params ?? {})) {
    const text = typeof value === "object" ? filters[value.filter] : String(value);
    if (text !== undefined) query.set(name, text);
  }
  const response = await harness.request(`/${block.data.path}?${query}`);
  expect(response.status, `${block.title}?${query}`).toBe(200);
  return response.json();
}
const schemaOf = (block: BlockSpec) => {
  if (block.type === "kpi") return KpiDataSchema;
  return block.type === "chart" ? chartDataSchema(block.chart.kind) : TableDataSchema;
};

const post = (path: string, body: unknown) =>
  harness.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("the pages and widgets", () => {
  it("resolve, every file of ui/ in use", () => {
    const used = new Set<string>();
    const track = (path: string) => {
      used.add(path);
      return read(path);
    };
    for (const { spec } of pages) expect(resolveSpec("page", spec, track)).toMatchObject({ ok: true });
    for (const { spec } of widgets) expect(resolveSpec("widget", spec, track)).toMatchObject({ ok: true });
    expect([...used].sort()).toEqual(
      readdirSync(join(dir, "ui"))
        .map((file) => `ui/${file}`)
        .sort(),
    );
  });

  it("name only strings that both languages have", () => {
    const files = readdirSync(join(dir, "ui")).map((file) => readFileSync(join(dir, "ui", file), "utf8"));
    const keys = new Set(
      [...files, JSON.stringify(manifest)].flatMap((text) => text.match(/(?<="investments:)[^"]+/g)),
    );
    const lookup = (strings: object, key: string | null) =>
      (key ?? "")
        .split(".")
        .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], strings);
    for (const key of keys)
      for (const strings of [en, it_]) expect(lookup(strings, key), `${key}`).toBeTypeOf("string");
  });

  it("get data in the shape each block expects, on an empty instance and with a portfolio", async () => {
    const check = async (filters: Record<string, string>) => {
      for (const block of allBlocks()) if (block.type !== "form") schemaOf(block).parse(await load(block, filters));
    };
    await check({});
    await post("/instruments", { symbol: "TNSW" });
    await post("/transactions", buy);
    await post("/prices", { instrumentId: 1, date: "2030-03-05", price: 97 });
    await check({});
    await check({ "period.from": "2030-01", "period.to": "2030-03", "instrument.value": "1" });
  });

  it("name every kind, note and drawdown the API gives", () => {
    const named = (page: string, field: string) =>
      blocksOf(page)
        .flatMap((block) => (block.type === "table" ? block.columns : []))
        .find((column) => column.field === field)
        ?.values?.map(({ value }) => value);
    expect(named("ui/transactions.page.json", "kind")).toEqual(InvestmentKindSchema.options);
    expect(named("ui/overview.page.json", "note")).toEqual(Object.keys(en.notes));
    expect(named("ui/overview.page.json", "id")).toEqual(Object.keys(en.drawdowns));
    const [add] = blocksOf("ui/transactions.page.json").filter((block) => block.type === "form");
    expect(add?.fields.find(({ name }) => name === "kind")?.options).toMatchObject(
      InvestmentKindSchema.options.map((value) => ({ value })),
    );
  });

  it("have forms whose fields the API reads and whose choices load", async () => {
    const values: Record<string, unknown> = {
      ...{ ...buy, price: 97.5, exchange: "XETR", isin: null, withRecords: true },
      name: "World",
    };
    // Each page leaves its row deleted, so the instruments go last.
    await post("/instruments", { symbol: "TNSB" });
    for (const page of ["transactions", "prices", "instruments"]) {
      const blocks = blocksOf(`ui/${page}.page.json`);
      const [table] = blocks.filter((block) => block.type === "table");
      const [add] = blocks.filter((block) => block.type === "form");
      if (!table || !add) throw new Error(`${page} has no table or no form`);
      for (const form of [add, rowForm(table, "edit"), rowForm(table, "remove")]) {
        const { rows } = (await load(table, {})) as { rows: { id: number; version: number }[] };
        const row = form === add ? {} : { id: rows.at(-1)?.id, version: rows.at(-1)?.version };
        for (const { options } of form?.fields ?? [])
          if (options && !Array.isArray(options))
            OptionsDataSchema.parse(await (await harness.request(`/${options.path}`)).json());
        const read = (form?.fields ?? []).map(({ name }) => [name, name === "symbol" ? "TNSW" : values[name]]);
        const response = await harness.request(`/${form?.submit.path}`, {
          method: form?.submit.method ?? "",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...Object.fromEntries(read), ...row }),
        });
        expect([200, 201], `${form?.title}`).toContain(response.status);
      }
    }
  });
});
