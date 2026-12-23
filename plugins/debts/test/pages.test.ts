import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LiabilityKindSchema } from "@tansuhq/contracts";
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

const terms = { principal: 100_000, rate: 0.12, instalments: 3, firstMonth: "2030-03" };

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
    const keys = new Set([...files, JSON.stringify(manifest)].flatMap((text) => text.match(/(?<="debts:)[^"]+/g)));
    const lookup = (strings: object, key: string | null) =>
      (key ?? "")
        .split(".")
        .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], strings);
    for (const key of keys)
      for (const strings of [en, it_]) expect(lookup(strings, key), `${key}`).toBeTypeOf("string");
  });

  it("get data in the shape each block expects, on an empty instance and with a debt", async () => {
    const check = async (filters: Record<string, string>) => {
      for (const block of allBlocks()) if (block.type !== "form") schemaOf(block).parse(await load(block, filters));
    };
    await check({});
    await post("/liabilities", { name: "Van", kind: "loan", ...terms });
    await post("/balances", { month: "2030-02", balance: 1_200, liabilityId: 1 });
    await check({});
    await check({ "period.from": "2030-01", "period.to": "2030-03", "liability.value": "1" });
  });

  it("name every kind, in the forms and the table", () => {
    const [table] = blocksOf("ui/overview.page.json").filter((block) => block.type === "table");
    const [add] = blocksOf("ui/overview.page.json").filter((block) => block.type === "form");
    const kinds = LiabilityKindSchema.options.map((value) => ({ value, label: `debts:kinds.${value}` }));
    expect(table?.columns.find(({ field }) => field === "kind")?.values).toEqual(kinds);
    for (const form of [add, table && rowForm(table, "edit")])
      expect(form?.fields.find(({ name }) => name === "kind")?.options).toEqual(kinds);
  });

  it("have forms whose fields the API reads and whose choices load", async () => {
    const values: Record<string, unknown> = {
      ...terms,
      month: "2030-03",
      balance: 1_200,
      payment: 90,
      interest: null,
      liabilityId: 1,
      kind: "mortgage",
      withBalances: true,
    };
    await post("/liabilities", { name: "Van", kind: "loan" });
    for (const spec of ["ui/balances.page.json", "ui/overview.page.json"]) {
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

describe("the chart, the KPIs and the table", () => {
  const get = async (path: string) => (await harness.request(path)).json();
  const debts = async () => (await get("/liabilities")).rows;

  it("are empty without a debt, or with one nobody described", async () => {
    const empty = async () => {
      expect(await get("/kpi/owed")).toEqual({ value: null, previous: null });
      expect(await get("/kpi/paid")).toEqual({ value: null });
      expect(await get("/series/owed")).toEqual({
        x: [],
        series: [
          { key: "owed", values: [] },
          { key: "planned", values: [] },
        ],
      });
    };
    await empty();
    await post("/liabilities", { name: "Card", kind: "credit" });
    await empty();
    expect(await debts()).toMatchObject([{ balance: null, payment: null, paidOff: null }]);
  });

  it("follow every debt from the first one's start to the last one's end", async () => {
    await post("/liabilities", { name: "Van", kind: "loan", ...terms });
    await post("/liabilities", { name: "Card", kind: "credit" });
    await post("/balances", { month: "2030-03", balance: 500, payment: 70, liabilityId: 2 });
    await post("/liabilities", { name: "Roof", kind: "loan", ...terms, rate: 0, firstMonth: "2030-08" });
    expect(await get("/series/owed")).toEqual({
      x: ["2030-02", "2030-03", "2030-04", "2030-05", "2030-06", "2030-07", "2030-08", "2030-09", "2030-10"],
      series: [
        { key: "owed", values: [100_000, 67_498, null, null, null, null, null, null, null] },
        { key: "planned", values: [null, 67_498, 33_666, 0, 0, 100_000, 66_667, 33_334, 0] },
      ],
    });
    expect(await get("/kpi/owed")).toEqual({ value: 67_498, previous: null });
    expect(await get("/kpi/paid")).toEqual({ value: 34_072 });
    expect(await debts()).toMatchObject([
      { name: "Van", balance: 66_998, payment: 34_002, paidOff: "2030-05" },
      { name: "Card", balance: 500, payment: 70, paidOff: null },
      { name: "Roof", balance: null, payment: null, paidOff: "2030-10" },
    ]);
  });

  it("compare with a year ago, and say zero once all is paid off", async () => {
    await post("/liabilities", { name: "Van", kind: "loan", ...terms });
    harness.clock.set("2031-04-10T12:00:00Z");
    expect(await get("/kpi/owed")).toEqual({ value: 0, previous: 33_666 });
    expect(await get("/kpi/paid")).toEqual({ value: null });
    expect(await debts()).toMatchObject([{ balance: 0, payment: null, paidOff: "2030-05" }]);
  });

  it("stop where a chart does", async () => {
    await post("/liabilities", { name: "Old", kind: "other" });
    await post("/balances", { month: "1900-01", balance: 5, liabilityId: 1 });
    expect((await get("/series/owed")).x).toHaveLength(1_000);
  });
});
