import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AssetClassSchema } from "@tansuhq/contracts";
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
    const keys = new Set([...files, JSON.stringify(manifest)].flatMap((text) => text.match(/(?<="net-worth:)[^"]+/g)));
    const lookup = (strings: object, key: string | null) =>
      (key ?? "")
        .split(".")
        .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], strings);
    for (const key of keys)
      for (const strings of [en, it_]) expect(lookup(strings, key), `${key}`).toBeTypeOf("string");
  });

  it("get data in the shape each block expects, on an empty instance and with balances", async () => {
    const check = async (filters: Record<string, string>) => {
      for (const block of allBlocks()) if (block.type !== "form") schemaOf(block).parse(await load(block, filters));
    };
    await check({});
    await post("/accounts", { name: "Conto", class: "cash" });
    await post("/balances", { month: "2030-02", balance: 1_200, accountId: 1 });
    await check({});
    await check({ "period.from": "2030-01", "period.to": "2030-03", "account.value": "1" });
  });

  it("name every class, in the forms, the tables and the chart", () => {
    const classes = [...AssetClassSchema.options];
    const tables = [...blocksOf("ui/accounts.page.json"), ...blocksOf("ui/overview.page.json")].filter(
      (block) => block.type === "table",
    );
    const chart = blocksOf("ui/overview.page.json").find((block) => block.title === "net-worth:charts.byClass");
    expect(tables).toHaveLength(2);
    for (const table of tables) {
      const column = table.columns.find(({ field }) => field === "class");
      expect(column?.values).toEqual(classes.map((value) => ({ value, label: `net-worth:classes.${value}` })));
    }
    expect(chart).toMatchObject({
      chart: { series: classes.map((key) => ({ key, label: `net-worth:classes.${key}` })) },
    });
    const [accounts] = tables;
    const [add] = blocksOf("ui/accounts.page.json").filter((block) => block.type === "form");
    for (const form of [add, accounts && rowForm(accounts, "edit")])
      expect(form?.fields.find(({ name }) => name === "class")?.options).toEqual(
        accounts?.columns.find(({ field }) => field === "class")?.values,
      );
  });

  it("have forms whose fields the API reads and whose choices load", async () => {
    const values: Record<string, unknown> = {
      month: "2030-03",
      balance: 1_200,
      costBasis: null,
      accountId: 1,
      class: "pension",
      liquid: true,
      elsewhereFrom: "2030-02",
      withBalances: true,
    };
    await post("/accounts", { name: "Conto", class: "cash" });
    for (const spec of ["ui/balances.page.json", "ui/accounts.page.json"]) {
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

describe("the charts, the KPIs and the holdings", () => {
  const get = async (path: string) => (await harness.request(path)).json();
  const fund = {
    ...{ id: "1", name: "Fund", class: "investments", liquid: true },
    series: [{ month: "2030-03", balance: 500, costBasis: 400, carried: false }],
  };
  const van = {
    ...{ id: "1", name: "Van", kind: "loan" },
    schedule: [{ month: "2030-03", balance: 90, payment: 0, interest: 0, projected: false }],
  };
  /** The current month only: a fake that ignores the range would answer for every one. */
  const onlyMarch =
    <T>(answer: T) =>
    ({ to }: { to: string }) =>
      to >= "2030-03" ? [answer] : [];
  beforeEach(async () => {
    harness.close();
    harness = await start({
      now: "2030-03-10T12:00:00Z",
      providers: {
        "asset-balances@1": { accounts: onlyMarch(fund) },
        "liabilities@1": { list: onlyMarch(van) },
      },
    });
    await post("/accounts", { name: "Conto", class: "cash" });
    await post("/accounts", { name: "Home", class: "property" });
    for (const [month, accountId, balance] of [
      ["2029-03", 1, 70],
      ["2030-01", 1, 100],
      ["2030-02", 2, 1_000],
    ])
      await post("/balances", { month, accountId, balance });
  });

  it("follow assets, debts and net worth, and each class, up to the current month", async () => {
    const trend = await get("/series/net-worth?from=2030-01&to=2030-12");
    expect(trend).toEqual({
      x: ["2030-01", "2030-02", "2030-03"],
      series: [
        { key: "netWorth", values: [100, 1_100, 1_510] },
        { key: "assets", values: [100, 1_100, 1_600] },
        { key: "liabilities", values: [0, 0, 90] },
      ],
    });
    const split = await get("/series/by-class?from=2030-01");
    expect(split.x).toEqual(trend.x);
    expect(split.series.slice(0, 4)).toEqual([
      { key: "cash", values: [100, 100, 100] },
      { key: "investments", values: [0, 0, 500] },
      { key: "pension", values: [null, null, null] },
      { key: "property", values: [0, 1_000, 1_000] },
    ]);
    expect((await get("/series/net-worth")).x).toHaveLength(12);
    expect((await get("/series/net-worth?from=2030-04")).x).toEqual([]);
  });

  it("refuse a wrong range or an endless one", async () => {
    for (const path of ["net-worth", "by-class"])
      for (const query of ["from=2030", "to=2030-13", "from=1900-01"])
        expect((await harness.request(`/series/${path}?${query}`)).status, query).toBe(400);
  });

  it("compare now with a year ago, when there is one", async () => {
    expect(await get("/kpi/now")).toEqual({ value: 1_510, previous: 70 });
    expect(await get("/kpi/liquid")).toEqual({ value: 600, previous: 70 });
    harness.clock.set("2030-02-10T12:00:00Z");
    expect(await get("/kpi/now")).toEqual({ value: 1_100, previous: null });
    expect(await get("/kpi/liquid")).toEqual({ value: 100, previous: null });
  });

  it("list every plugin's accounts by name, without the ones worth nothing", async () => {
    await post("/accounts", { name: "Closed", class: "cash" });
    await post("/balances", { month: "2030-01", accountId: 3, balance: 0 });
    expect((await get("/holdings")).rows).toEqual([
      { id: "net-worth/1", name: "Conto", class: "cash", plugin: "net-worth", balance: 100, costBasis: null },
      { id: "net-worth/2", name: "Home", class: "property", plugin: "net-worth", balance: 1_000, costBasis: null },
      {
        ...{ id: "test-provider/1", name: "Fund", class: "investments", plugin: "test-provider" },
        ...{ balance: 500, costBasis: 400 },
      },
    ]);
  });
});
