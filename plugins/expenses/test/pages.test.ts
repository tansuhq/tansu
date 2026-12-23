import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHarness, type Harness } from "@tansuhq/sdk/testing";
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
import plugin from "../src/index.ts";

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

let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({
    dir,
    plugin,
    providers: { "monthly-income@1": { series: async () => [], sources: async () => [] } },
  });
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
    const keys = new Set([...files, JSON.stringify(manifest)].flatMap((text) => text.match(/(?<="expenses:)[^"]+/g)));
    const lookup = (strings: object, key: string | null) =>
      (key ?? "")
        .split(".")
        .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], strings);
    for (const key of keys)
      for (const strings of [en, it_]) expect(lookup(strings, key), `${key}`).toBeTypeOf("string");
  });

  it("get data in the shape each block expects, on an empty instance and with expenses", async () => {
    const check = async (filters: Record<string, string>) => {
      for (const block of allBlocks()) if (block.type !== "form") schemaOf(block).parse(await load(block, filters));
    };
    await check({});
    harness.clock.set("2030-03-10T12:00:00Z");
    await post("/transactions", { date: "2030-03-02", amount: 1_200, categoryId: 3, merchant: "Shop" });
    await post("/recurring", { amount: 500, categoryId: 1, day: 5, firstMonth: "2030-01" });
    await check({});
    await check({ "period.from": "2030-01", "period.to": "2030-03", "category.value": "3" });
  });

  it("have forms whose fields the API reads and whose choices load", async () => {
    const values: Record<string, unknown> = {
      date: "2030-03-02",
      amount: 1_200,
      categoryId: 3,
      day: 5,
      firstMonth: "2030-01",
      lastMonth: null,
      merchant: null,
      description: "x",
      name: "Pets",
      fixed: true,
      moveTo: null,
    };
    harness.clock.set("2030-03-10T12:00:00Z");
    for (const { spec } of pages) {
      const blocks = blocksOf(spec);
      const table = blocks.find((block) => block.type === "table");
      const add = blocks.find((block) => block.type === "form");
      if (table?.type !== "table" || add?.type !== "form") continue;
      for (const form of [add, rowForm(table, "edit"), rowForm(table, "remove")]) {
        const { rows } = (await load(table, {})) as { rows: { id: number; version: number }[] };
        const row = form === add ? {} : { id: rows.at(-1)?.id, version: rows.at(-1)?.version };
        for (const { options } of form?.fields ?? [])
          if (options && !Array.isArray(options))
            OptionsDataSchema.parse(await (await harness.request(`/${options.path}`)).json());
        const body = Object.fromEntries((form?.fields ?? []).map(({ name }) => [name, values[name]]));
        const response = await harness.request(`/${form?.submit.path}`, {
          method: form?.submit.method ?? "",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...body, ...row }),
        });
        expect([200, 201], `${form?.title}`).toContain(response.status);
      }
    }
  });
});

describe("the charts' endpoints", () => {
  const get = async (path: string) => (await harness.request(path)).json();
  beforeEach(async () => {
    harness.clock.set("2030-03-10T12:00:00Z");
    await post("/transactions", { date: "2029-01-05", amount: 900, categoryId: 5 });
    await post("/transactions", { date: "2030-01-05", amount: 700, categoryId: 1 });
    await post("/transactions", { date: "2030-01-06", amount: 300, categoryId: 3 });
    await post("/transactions", { date: "2030-03-06", amount: 100, categoryId: 3 });
  });

  it("split each month into fixed and flexible, with a gap where nothing was recorded", async () => {
    expect(await get("/series/monthly?from=2030-01")).toEqual({
      x: ["2030-01", "2030-02", "2030-03"],
      series: [
        { key: "fixed", values: [700, null, 0] },
        { key: "flexible", values: [300, null, 100] },
      ],
    });
    expect((await get("/series/monthly")).x).toHaveLength(12);
    expect((await get("/series/monthly?from=2030-05")).x).toEqual([]);
  });

  it("refuse a wrong range or an endless one", async () => {
    for (const path of ["/series/monthly?from=2030", "/series/monthly?from=1900-01", "/chart/by-category?last=0"])
      expect((await harness.request(path)).status, path).toBe(400);
  });

  it("give each category its own order, for its colour, in a range or the last months", async () => {
    expect((await get("/chart/by-category?from=2030-01&to=2030-01")).items).toEqual([
      { key: "1", label: "Housing", value: 700, order: 1 },
      { key: "3", label: "Groceries", value: 300, order: 3 },
    ]);
    const keys = async (query: string) =>
      (await get(`/chart/by-category${query}`)).items.map(({ key }: { key: string }) => key);
    expect(await keys("?last=1")).toEqual(["3"]);
    expect(await keys("")).toEqual(["5", "1", "3"]);
  });
});
