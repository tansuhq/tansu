import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { IncomeKindSchema } from "@tansuhq/contracts";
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
  harness = await createHarness({ dir, plugin });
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
    const keys = new Set([...files, JSON.stringify(manifest)].flatMap((text) => text.match(/(?<="income:)[^"]+/g)));
    const lookup = (strings: object, key: string | null) =>
      (key ?? "")
        .split(".")
        .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], strings);
    for (const key of keys)
      for (const strings of [en, it_]) expect(lookup(strings, key), `${key}`).toBeTypeOf("string");
  });

  it("get data in the shape each block expects, on an empty instance and with income", async () => {
    const check = async (filters: Record<string, string>) => {
      for (const block of allBlocks()) if (block.type !== "form") schemaOf(block).parse(await load(block, filters));
    };
    await check({});
    harness.clock.set("2030-03-10T12:00:00Z");
    await post("/sources", { name: "Day job", kind: "work" });
    await post("/entries", { month: "2030-02", amount: 1_200, sourceId: 1 });
    await check({});
    await check({ "period.from": "2030-01", "period.to": "2030-03", "source.value": "1" });
  });

  it("name every kind of source, in the form, the table and the chart", () => {
    const [table] = blocksOf("ui/sources.page.json").filter((block) => block.type === "table");
    const [chart] = blocksOf("ui/log.page.json").filter((block) => block.type === "chart");
    const kinds = [...IncomeKindSchema.options];
    const column = table?.columns.find(({ field }) => field === "kind");
    expect(column?.values?.map(({ value }) => value)).toEqual(kinds);
    expect(chart?.chart).toMatchObject({ series: kinds.map((key) => ({ key, label: `income:kinds.${key}` })) });
    for (const form of table ? [rowForm(table, "edit")] : [])
      expect(form?.fields.find(({ name }) => name === "kind")?.options).toEqual(column?.values);
  });

  it("have forms whose fields the API reads and whose choices load", async () => {
    const values: Record<string, unknown> = {
      month: "2030-03",
      amount: 1_200,
      sourceId: 1,
      kind: "pension",
      moveTo: null,
    };
    await post("/sources", { name: "Day job", kind: "work" });
    for (const { spec } of pages) {
      const blocks = blocksOf(spec);
      const [table] = blocks.filter((block) => block.type === "table");
      const [add] = blocks.filter((block) => block.type === "form");
      if (!table || !add) throw new Error(`${spec} has no table or no form`);
      for (const form of [add, rowForm(table, "edit"), rowForm(table, "remove")]) {
        const { rows } = (await load(table, {})) as { rows: { id: number; version: number }[] };
        const row = form === add ? {} : { id: rows.at(-1)?.id, version: rows.at(-1)?.version };
        for (const { options } of form?.fields ?? [])
          if (options && !Array.isArray(options))
            OptionsDataSchema.parse(await (await harness.request(`/${options.path}`)).json());
        const read = (form?.fields ?? []).map(({ name }) => [name, name === "name" ? "Garden" : values[name]]);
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

describe("the chart and the KPI", () => {
  const get = async (path: string) => (await harness.request(path)).json();
  beforeEach(async () => {
    harness.clock.set("2030-03-10T12:00:00Z");
    await post("/sources", { name: "Day job", kind: "work" });
    await post("/sources", { name: "Side job", kind: "work" });
    await post("/sources", { name: "Flat", kind: "property" });
    for (const [month, sourceId, amount] of [
      ["2029-02", 1, 900],
      ["2029-12", 1, 1_000],
      ["2029-12", 2, 50],
      ["2030-02", 1, 1_000],
      ["2030-02", 3, -200],
      ["2030-04", 1, 5],
    ])
      await post("/entries", { month, sourceId, amount });
  });

  it("split each month by kind, with a gap where nothing was recorded, up to the current month", async () => {
    const chart = await get("/series/monthly?from=2029-12&to=2030-12");
    expect(chart.x).toEqual(["2029-12", "2030-01", "2030-02", "2030-03"]);
    expect(chart.series).toEqual([
      { key: "work", values: [1_050, null, 1_000, null] },
      { key: "pension", values: [0, null, 0, null] },
      { key: "property", values: [0, null, -200, null] },
      { key: "investment", values: [0, null, 0, null] },
      { key: "other", values: [0, null, 0, null] },
    ]);
    expect((await get("/series/monthly")).x).toHaveLength(12);
    expect((await get("/series/monthly?from=2030-05")).x).toEqual([]);
  });

  it("refuse a wrong range or an endless one", async () => {
    for (const query of ["from=2030", "to=2030-13", "from=1900-01"])
      expect((await harness.request(`/series/monthly?${query}`)).status, query).toBe(400);
  });

  it("compare the last month with the same one a year before", async () => {
    expect(await get("/kpi/last-month")).toEqual({ value: 800, previous: 900 });
    harness.clock.set("2030-01-10T12:00:00Z");
    expect(await get("/kpi/last-month")).toEqual({ value: 1_050, previous: null });
    harness.clock.set("2030-02-10T12:00:00Z");
    expect(await get("/kpi/last-month")).toEqual({ value: null, previous: null });
  });
});
