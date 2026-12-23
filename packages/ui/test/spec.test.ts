import { describe, expect, it } from "vitest";
import {
  BlockSpecSchema,
  CartesianDataSchema,
  ChartSpecSchema,
  chartDataSchema,
  DataBindingSchema,
  dataUrl,
  FieldErrorsSchema,
  FormSpecSchema,
  KpiDataSchema,
  KpiSpecSchema,
  MAX_CHART_ITEMS,
  MAX_CHART_POINTS,
  MAX_CHART_SERIES,
  MAX_FORM_FIELDS,
  MAX_PAGE_BLOCKS,
  MAX_PAGE_FILTERS,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  OptionsDataSchema,
  PageSpecFileSchema,
  resolveSpec,
  rowForm,
  TableDataSchema,
  TableSpecSchema,
  UnavailableSchema,
  WidgetSpecSchema,
} from "../src/spec.ts";

const kpi = {
  spec: 1,
  type: "kpi",
  title: "ledger:kpi.balance",
  data: { path: "kpi/balance", params: { months: 12 } },
  format: "money",
  good: "up",
};

describe("spec schemas", () => {
  it("accepts a kpi and a page", () => {
    expect(KpiSpecSchema.parse(kpi)).toEqual(kpi);
    expect(
      PageSpecFileSchema.safeParse({
        spec: 1,
        type: "page",
        title: "ledger:pages.overview",
        blocks: [{ block: "ui/balance.kpi.json", span: { sm: 12, md: 6, lg: 3 } }, { block: kpi }],
      }).success,
    ).toBe(true);
  });

  it("rejects a wrong version, an unknown type, literal text, unknown fields and bad formats", () => {
    for (const bad of [
      { ...kpi, spec: 2 },
      { ...kpi, type: "gauge" },
      { ...kpi, title: "Balance" },
      { ...kpi, colour: "#ff0000" },
      { ...kpi, format: "currency" },
      { ...kpi, good: "sideways" },
      { ...kpi, decimals: 7 },
    ])
      expect(BlockSpecSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a page with no blocks, too many blocks, a nested page or a bad span", () => {
    const page = (blocks: unknown[]) => ({ spec: 1, type: "page", title: "ledger:pages.p", blocks });
    expect(PageSpecFileSchema.safeParse(page([])).success).toBe(false);
    expect(PageSpecFileSchema.safeParse(page(Array(MAX_PAGE_BLOCKS + 1).fill({ block: kpi }))).success).toBe(false);
    expect(PageSpecFileSchema.safeParse(page([{ block: page([{ block: kpi }]) }])).success).toBe(false);
    expect(PageSpecFileSchema.safeParse(page([{ block: kpi, span: { md: 13 } }])).success).toBe(false);
    expect(PageSpecFileSchema.safeParse(page([{ block: "../outside.json" }])).success).toBe(false);
  });

  it("binds data only to paths under the plugin's own API", () => {
    for (const path of ["kpi/balance", "summary/by-category", "a.b/c_d~e"])
      expect(DataBindingSchema.safeParse({ path }).success).toBe(true);
    for (const path of [
      "/api/p/other/x",
      "https://evil.example/x",
      "//evil.example/x",
      "../other/x",
      "kpi/../../other",
      "kpi/./x",
      "kpi?x=1",
      "kpi#x",
      "",
      "a//b",
      ".hidden",
    ])
      expect(DataBindingSchema.safeParse({ path }).success, path).toBe(false);
  });

  it("checks a kpi response and the unavailable answer", () => {
    expect(KpiDataSchema.safeParse({ value: 1, previous: null }).success).toBe(true);
    expect(KpiDataSchema.safeParse({ value: null }).success).toBe(true);
    expect(KpiDataSchema.safeParse({ value: "1" }).success).toBe(false);
    expect(UnavailableSchema.safeParse({ unavailable: "ledger:missing.income" }).success).toBe(true);
    expect(UnavailableSchema.safeParse({ unavailable: "<b>no</b>" }).success).toBe(false);
  });
});

const table = {
  spec: 1,
  type: "table",
  title: "ledger:tables.entries",
  data: { path: "entries", params: { from: { filter: "period.from" } } },
  columns: [
    { field: "date", label: "ledger:cols.date", format: "date", sortable: true },
    { field: "merchant", label: "ledger:cols.merchant" },
    { field: "amount", label: "ledger:cols.amount", format: "money", align: "end", sortable: true },
  ],
  sort: { field: "date", direction: "desc" },
  paging: "cursor",
};

describe("table spec", () => {
  it("lets a column name its values, each with an i18n key", () => {
    const naming = (values: unknown) =>
      TableSpecSchema.safeParse({ ...table, columns: [{ field: "date", label: "x:kind", values }] }).success;
    expect(naming([{ value: "work", label: "x:kinds.work" }])).toBe(true);
    expect(naming([{ value: "work", label: "Work" }])).toBe(false);
    expect(naming([])).toBe(false);
  });

  it("accepts a table, as a block, in a page and as a widget", () => {
    expect(TableSpecSchema.parse(table)).toEqual(table);
    expect(BlockSpecSchema.safeParse(table).success).toBe(true);
    expect(
      PageSpecFileSchema.safeParse({ spec: 1, type: "page", title: "ledger:pages.p", blocks: [{ block: table }] })
        .success,
    ).toBe(true);
    const { sort: _sort, paging: _paging, ...bare } = table;
    expect(TableSpecSchema.safeParse(bare).success).toBe(true);
  });

  it("rejects bad columns, a sort on no column, unknown paging and unknown fields", () => {
    const columns = (list: unknown[]) => ({ ...table, columns: list, sort: undefined });
    for (const bad of [
      columns([]),
      columns(Array.from({ length: MAX_TABLE_COLUMNS + 1 }, (_, i) => ({ field: `f${i}`, label: "ledger:c" }))),
      columns([{ field: "a b", label: "ledger:c" }]),
      columns([{ field: "a", label: "A column" }]),
      columns([{ field: "a", label: "ledger:c", format: "currency" }]),
      columns([{ field: "a", label: "ledger:c", align: "center" }]),
      columns([{ field: "a", label: "ledger:c", width: 40 }]),
      columns([
        { field: "a", label: "ledger:c" },
        { field: "a", label: "ledger:d" },
      ]),
      { ...table, sort: { field: "category", direction: "desc" } },
      { ...table, sort: { field: "date", direction: "down" } },
      { ...table, paging: "pages" },
      { ...table, edit: { form: "../edit.form.json" } },
      { ...table, edit: { form: { ...form, type: "kpi" } } },
      { ...table, edit: "ui/edit.form.json" },
    ])
      expect(BlockSpecSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(TableSpecSchema.safeParse({ ...table, sort: { field: "category", direction: "asc" } })).toMatchObject({
      success: false,
      error: { issues: [{ path: ["sort", "field"], message: "not one of the columns" }] },
    });
  });

  it("checks a table response: rows with an id, an optional cursor", () => {
    expect(TableDataSchema.safeParse({ rows: [{ id: 1, amount: 5 }], nextCursor: "abc" }).success).toBe(true);
    expect(TableDataSchema.safeParse({ rows: [{ id: "a" }], nextCursor: null }).success).toBe(true);
    expect(TableDataSchema.parse({ rows: [{ id: "a", extra: { x: 1 } }] }).rows[0]).toEqual({
      id: "a",
      extra: { x: 1 },
    });
    for (const bad of [
      {},
      { rows: [{ amount: 5 }] },
      { rows: [{ id: null }] },
      { rows: [], nextCursor: 5 },
      { rows: Array.from({ length: MAX_TABLE_ROWS + 1 }, (_, id) => ({ id })) },
    ])
      expect(TableDataSchema.safeParse(bad).success).toBe(false);
  });
});

const form = {
  spec: 1,
  type: "form",
  title: "ledger:forms.add",
  fields: [
    { name: "date", label: "ledger:fields.date", input: "date", required: true },
    { name: "amount", label: "ledger:fields.amount", input: "money", required: true, min: 1 },
    { name: "categoryId", label: "ledger:fields.category", input: "select", options: { path: "categories/options" } },
    {
      name: "kind",
      label: "ledger:fields.kind",
      input: "select",
      options: [
        { value: "in", label: "ledger:kinds.in" },
        { value: 2, label: "ledger:kinds.out" },
      ],
    },
    { name: "note", label: "ledger:fields.note", input: "textarea", maxLength: 500, help: "ledger:fields.noteHelp" },
    { name: "done", label: "ledger:fields.done", input: "toggle" },
  ],
  submit: { method: "POST", path: "entries", label: "ledger:actions.add" },
};

describe("form spec", () => {
  it("accepts a form in a page, but not as a widget", () => {
    expect(FormSpecSchema.parse(form)).toEqual(form);
    expect(BlockSpecSchema.safeParse(form).success).toBe(true);
    expect(WidgetSpecSchema.safeParse(form).success).toBe(false);
    expect(WidgetSpecSchema.safeParse(kpi).success).toBe(true);
    expect(WidgetSpecSchema.safeParse(table).success).toBe(true);
  });

  it("rejects fields that do not fit their input, repeats, and the names the shell sends itself", () => {
    const field = (extra: object) => ({ ...form, fields: [{ name: "a", label: "ledger:a", ...extra }] });
    for (const bad of [
      field({ input: "colour" }),
      field({ input: "select" }),
      field({ input: "text", options: [{ value: 1, label: "ledger:x" }] }),
      field({ input: "select", options: [] }),
      field({ input: "select", options: [{ value: 1, label: "One" }] }),
      field({ input: "select", options: { path: "../x" } }),
      field({ input: "number", maxLength: 3 }),
      field({ input: "text", min: 1 }),
      field({ input: "number", min: 5, max: 1 }),
      field({ input: "text", placeholder: "x" }),
      field({ input: "text", default: "x" }),
      field({ input: "date", default: "2030-01-01" }),
      field({ input: "date", default: "this-month" }),
      field({ input: "month", default: "today" }),
      field({ input: "select", options: [{ value: 1, label: "ledger:x" }], default: "1" }),
      field({ input: "select", options: { path: "categories/options" }, default: 1 }),
      { ...form, fields: [] },
      {
        ...form,
        fields: Array.from({ length: MAX_FORM_FIELDS + 1 }, (_, i) => ({
          name: `f${i}`,
          label: "ledger:x",
          input: "text",
        })),
      },
      { ...form, fields: [form.fields[0], form.fields[0]] },
      { ...form, fields: [{ name: "version", label: "ledger:x", input: "text" }] },
      { ...form, submit: { ...form.submit, method: "GET" } },
      { ...form, submit: { ...form.submit, path: "/api/_tansu/users" } },
    ])
      expect(FormSpecSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it("takes a start for a date, a month and a static select", () => {
    const fields = [
      { name: "a", label: "ledger:a", input: "date", default: "today" },
      { name: "b", label: "ledger:b", input: "month", default: "this-month" },
      { name: "c", label: "ledger:c", input: "select", options: [{ value: 1, label: "ledger:x" }], default: 1 },
    ];
    expect(FormSpecSchema.parse({ ...form, fields }).fields).toEqual(fields);
  });

  it("checks a select's loaded options and a 422's fields", () => {
    expect(OptionsDataSchema.safeParse([{ value: 1, label: "Groceries" }]).success).toBe(true);
    expect(OptionsDataSchema.safeParse([{ value: true, label: "x" }]).success).toBe(false);
    expect(
      FieldErrorsSchema.safeParse({
        error: {
          code: "validation",
          message: "x",
          fields: { amount: "ledger:errors.tooBig", date: "validation.required" },
        },
      }).success,
    ).toBe(true);
    expect(FieldErrorsSchema.safeParse({ error: { code: "validation", fields: { a: "<b>no</b>" } } }).success).toBe(
      false,
    );
    expect(FieldErrorsSchema.safeParse({ error: { code: "conflict", fields: {} } }).success).toBe(false);
  });
});

const chartSpec = {
  spec: 1,
  type: "chart",
  title: "ledger:charts.monthly",
  data: { path: "series/monthly", params: { months: 24 } },
  chart: {
    kind: "bar",
    x: { format: "month" },
    y: { format: "money-compact" },
    y2: { format: "percent", decimals: 0 },
    series: [
      { key: "fixed", label: "ledger:series.fixed", role: "ink", stack: "total" },
      { key: "flexible", label: "ledger:series.flexible", role: "neutral", stack: "total" },
      { key: "rate", label: "ledger:series.rate", role: "id-3", kind: "line", dashed: true, axis: "right" },
    ],
    trend: "fixed",
  },
};

describe("chart spec", () => {
  it("accepts a cartesian chart, in a page and as a widget", () => {
    expect(ChartSpecSchema.parse(chartSpec)).toEqual(chartSpec);
    expect(BlockSpecSchema.safeParse(chartSpec).success).toBe(true);
    expect(WidgetSpecSchema.safeParse(chartSpec).success).toBe(true);
    const minimal = {
      ...chartSpec,
      chart: { kind: "line", y: { format: "number" }, series: [chartSpec.chart.series[0]] },
    };
    expect(ChartSpecSchema.safeParse(minimal).success).toBe(true);
  });

  it("rejects colours, unknown kinds and roles, and series that do not add up", () => {
    const with_ = (chart: object) => ({ ...chartSpec, chart: { ...chartSpec.chart, ...chart } });
    const series = chartSpec.chart.series;
    for (const bad of [
      with_({ kind: "radar" }),
      with_({ series: [] }),
      with_({ series: Array.from({ length: MAX_CHART_SERIES + 1 }, (_, i) => ({ ...series[0], key: `s${i}` })) }),
      with_({ series: [{ ...series[0], role: "#ff0000" }] }),
      with_({ series: [{ ...series[0], role: "identity" }] }),
      with_({ series: [{ ...series[0], color: "red" }] }),
      with_({ series: [{ ...series[0], label: "Fixed" }] }),
      with_({ series: [{ ...series[0], stack: "Total stack" }] }),
      with_({ series: [series[0], series[0]] }),
      with_({ y2: undefined }),
      with_({ series: [series[0]], trend: undefined }),
      with_({ trend: "other" }),
      with_({ y: { format: "currency" } }),
      with_({ animation: true }),
      { ...chartSpec, options: {} },
    ])
      expect(ChartSpecSchema.safeParse(bad).success, JSON.stringify(bad.chart)).toBe(false);
  });

  it("checks a chart response: one value per x", () => {
    expect(
      CartesianDataSchema.safeParse({ x: ["2026-01", "2026-02"], series: [{ key: "a", values: [1, null] }] }).success,
    ).toBe(true);
    expect(CartesianDataSchema.safeParse({ x: [], series: [] }).success).toBe(true);
    for (const bad of [
      { x: ["a"], series: [{ key: "a", values: [1, 2] }] },
      { x: ["a"], series: [{ key: "a", values: ["1"] }] },
      { x: [{}], series: [] },
      { x: Array.from({ length: MAX_CHART_POINTS + 1 }, (_, i) => i), series: [] },
      { series: [] },
    ])
      expect(CartesianDataSchema.safeParse(bad).success).toBe(false);
  });
});

describe("pie, treemap and sankey specs", () => {
  const item = (chart: object) => ({ ...chartSpec, chart });

  it("accepts each kind with a role or identity, also as a widget", () => {
    for (const chart of [
      { kind: "pie", role: "identity", format: "money", donut: true },
      { kind: "treemap", role: "id-2", format: "money-compact", decimals: 0 },
      { kind: "sankey", role: "identity", format: "money" },
    ]) {
      expect(ChartSpecSchema.safeParse(item(chart)).success, chart.kind).toBe(true);
      expect(WidgetSpecSchema.safeParse(item(chart)).success).toBe(true);
    }
  });

  it("rejects what a kind does not take", () => {
    for (const chart of [
      { kind: "pie", format: "money" },
      { kind: "pie", role: "#00ff00", format: "money" },
      { kind: "pie", role: "identity", format: "money", series: [] },
      { kind: "treemap", role: "identity", format: "money", donut: true },
      { kind: "sankey", role: "identity" },
      { kind: "line", role: "identity", format: "money" },
    ])
      expect(ChartSpecSchema.safeParse(item(chart)).success, JSON.stringify(chart)).toBe(false);
  });

  it("checks each kind's response", () => {
    const pie = chartDataSchema("pie");
    expect(pie.safeParse({ items: [{ key: "a", label: "A", value: 1, order: 1 }] }).success).toBe(true);
    for (const bad of [
      { items: [{ key: "a", label: "A", value: "1" }] },
      { items: [{ key: "a", label: "A", value: 1, order: 0 }] },
      {
        items: [
          { key: "a", label: "A", value: 1 },
          { key: "a", label: "B", value: 2 },
        ],
      },
      { items: Array.from({ length: MAX_CHART_ITEMS + 1 }, (_, i) => ({ key: `k${i}`, label: "x", value: 1 })) },
    ])
      expect(pie.safeParse(bad).success).toBe(false);
    const tree = chartDataSchema("treemap");
    expect(
      tree.safeParse({ items: [{ key: "a", label: "A", value: 2, children: [{ key: "b", label: "B", value: 2 }] }] })
        .success,
    ).toBe(true);
    expect(
      tree.safeParse({
        items: [{ key: "a", label: "A", value: 2, children: [{ key: "b", label: "B", value: 2, children: [] }] }],
      }).success,
    ).toBe(true);
    const sankey = chartDataSchema("sankey");
    const nodes = [
      { key: "a", label: "A", order: 1 },
      { key: "b", label: "B" },
    ];
    expect(sankey.safeParse({ nodes, links: [{ source: "a", target: "b", value: 3 }] }).success).toBe(true);
    for (const links of [
      [{ source: "a", target: "c", value: 1 }],
      [{ source: "a", target: "a", value: 1 }],
      [{ source: "a", target: "b", value: -1 }],
    ])
      expect(sankey.safeParse({ nodes, links }).success).toBe(false);
    expect(sankey.safeParse({ nodes: [...nodes, nodes[0]], links: [] }).success).toBe(false);
    expect(chartDataSchema("bar")).toBe(CartesianDataSchema);
  });
});

describe("a table's edit form", () => {
  const files: Record<string, unknown> = {
    "ui/edit.form.json": form,
    "ui/broken.form.json": { ...form, fields: [] },
    "ui/entries.table.json": { ...table, edit: { form: "ui/edit.form.json" } },
    "ui/broken.table.json": { ...table, edit: { form: "ui/broken.form.json" } },
    "ui/p.page.json": {
      spec: 1,
      type: "page",
      title: "ledger:pages.p",
      filters: [{ id: "period", input: "month-range" }],
      blocks: [
        { block: "ui/entries.table.json" },
        { block: { ...table, edit: { form: "ui/edit.form.json" } } },
        { block: { ...table, edit: { form } } },
        { block: kpi },
      ],
    },
    "ui/missing.page.json": {
      spec: 1,
      type: "page",
      title: "ledger:pages.p",
      blocks: [{ block: { ...table, edit: { form: "ui/none.json" } } }],
    },
  };
  const read = (path: string) => {
    if (!(path in files)) throw new Error("not found");
    return files[path];
  };

  it("reads form files in, for a page's table files, inline tables and widgets", () => {
    const page = resolveSpec("page", "ui/p.page.json", read);
    expect(page.ok).toBe(true);
    const blocks = page.ok && page.spec.type === "page" ? page.spec.blocks.map(({ block }) => block) : [];
    for (const block of blocks.slice(0, 3)) expect(block).toMatchObject({ edit: { form } });
    expect(blocks[3]).toEqual(kpi);
    expect(resolveSpec("widget", "ui/entries.table.json", read)).toMatchObject({ ok: true, spec: { edit: { form } } });
  });

  it("names the form file that is wrong or missing", () => {
    expect(resolveSpec("widget", "ui/broken.table.json", read)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^ui\/broken\.form\.json at fields: /),
    });
    expect(resolveSpec("page", "ui/missing.page.json", read)).toEqual({ ok: false, reason: "ui/none.json: not found" });
  });

  it("gives the shell the form only once it is read in", () => {
    expect(rowForm({ edit: { form } } as never, "edit")).toEqual(form);
    expect(rowForm({ edit: { form: "ui/edit.form.json" } } as never, "edit")).toBeNull();
    expect(rowForm({ edit: { form } } as never, "remove")).toBeNull();
  });
});

describe("dataUrl", () => {
  it("builds the plugin's URL with sorted params and filled filters", () => {
    expect(dataUrl("ledger", { path: "kpi/balance" })).toBe("/api/p/ledger/kpi/balance");
    expect(
      dataUrl(
        "ledger",
        {
          path: "series",
          params: { to: { filter: "period.to" }, months: 12, from: { filter: "period.from" }, all: true },
        },
        { "period.from": "2026-01" },
      ),
    ).toBe("/api/p/ledger/series?all=true&from=2026-01&months=12");
  });

  it("refuses a path that would leave the plugin's API", () => {
    expect(() => dataUrl("ledger", { path: "../core/users" })).toThrow(TypeError);
    expect(() => dataUrl("ledger", { path: "https://evil.example" })).toThrow(TypeError);
  });
});

describe("resolveSpec", () => {
  const files: Record<string, unknown> = {
    "ui/overview.page.json": {
      spec: 1,
      type: "page",
      title: "ledger:pages.overview",
      blocks: [{ block: "ui/balance.kpi.json", span: { md: 6 } }, { block: kpi }],
    },
    "ui/balance.kpi.json": kpi,
    "ui/broken.kpi.json": { ...kpi, format: "currency" },
    "ui/bad-block.page.json": {
      spec: 1,
      type: "page",
      title: "ledger:pages.x",
      blocks: [{ block: "ui/broken.kpi.json" }],
    },
    "ui/missing-block.page.json": {
      spec: 1,
      type: "page",
      title: "ledger:pages.x",
      blocks: [{ block: "ui/none.json" }],
    },
  };
  const read = (path: string) => {
    if (!(path in files)) throw new Error("not found");
    return files[path];
  };

  it("reads a page's block files in", () => {
    const resolved = resolveSpec("page", "ui/overview.page.json", read);
    expect(resolved).toEqual({
      ok: true,
      spec: {
        ...(files["ui/overview.page.json"] as object),
        blocks: [{ block: kpi, span: { md: 6 } }, { block: kpi }],
      },
    });
  });

  it("validates a widget", () => {
    expect(resolveSpec("widget", "ui/balance.kpi.json", read)).toEqual({ ok: true, spec: kpi });
    expect(resolveSpec("widget", "ui/overview.page.json", read).ok).toBe(false);
  });

  it("names the file, the field and the problem when something is wrong", () => {
    expect(resolveSpec("widget", "ui/broken.kpi.json", read)).toEqual({
      ok: false,
      reason: expect.stringMatching(/^ui\/broken\.kpi\.json at format: /),
    });
    expect(resolveSpec("page", "ui/bad-block.page.json", read)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^ui\/broken\.kpi\.json at format/),
    });
    expect(resolveSpec("page", "ui/missing-block.page.json", read)).toEqual({
      ok: false,
      reason: "ui/none.json: not found",
    });
    expect(resolveSpec("page", "ui/nope.json", read)).toEqual({ ok: false, reason: "ui/nope.json: not found" });
    expect(resolveSpec("page", "ui/balance.kpi.json", read).ok).toBe(false);
  });
});

describe("page filters", () => {
  const period = { id: "period", input: "month-range", default: { last: 12 } };
  const nature = {
    id: "nature",
    input: "select",
    label: "ledger:fields.nature",
    options: [{ value: "fixed", label: "ledger:nature.fixed" }],
    default: "fixed",
  };
  const page = (filters: unknown, params: Record<string, unknown> = {}) => ({
    spec: 1,
    type: "page",
    title: "ledger:pages.p",
    filters,
    blocks: [{ block: { ...kpi, data: { path: "kpi/balance", params } } }],
  });
  const resolve = (spec: unknown) => resolveSpec("page", "ui/p.page.json", () => spec);

  it("accepts a month range and a select, with static or loaded options", () => {
    const loaded = { id: "category", input: "select", label: "ledger:fields.category", options: { path: "options" } };
    const filters = [period, nature, loaded];
    const params = {
      from: { filter: "period.from" },
      to: { filter: "period.to" },
      nature: { filter: "nature.value" },
      categoryId: { filter: "category.value" },
    };
    expect(resolve(page(filters, params))).toMatchObject({ ok: true, spec: { filters } });
    expect(resolve(page([{ id: "period", input: "month-range" }])).ok).toBe(true);
  });

  it("rejects bad ids, shared ids, bad defaults, literal text and too many", () => {
    for (const bad of [
      [{ ...period, id: "a.b" }],
      [period, { ...nature, id: "period" }],
      [{ ...period, default: { last: 0 } }],
      [{ ...period, default: { first: 1 } }],
      [{ ...nature, default: "odd" }],
      [{ ...nature, label: "Nature" }],
      [{ ...nature, options: [] }],
      [{ id: "q", input: "text", label: "ledger:q" }],
      Array.from({ length: MAX_PAGE_FILTERS + 1 }, (_, index) => ({ ...period, id: `p${index}` })),
    ])
      expect(PageSpecFileSchema.safeParse(page(bad)).success, JSON.stringify(bad).slice(0, 80)).toBe(false);
  });

  it("refuses a param that names a filter, or a part of one, the page lacks", () => {
    for (const filter of ["category.value", "period.value", "period"]) {
      const resolved = resolve(page([period], { x: { filter } }));
      expect(resolved, filter).toMatchObject({ ok: false });
    }
    expect(resolve(page(undefined, { from: { filter: "period.from" } }))).toEqual({
      ok: false,
      reason: "ui/p.page.json: a param names period.from, a filter the page lacks",
    });
  });
});

describe("a table's remove form", () => {
  const remove = {
    spec: 1,
    type: "form",
    title: "ledger:forms.remove",
    fields: [],
    submit: { method: "DELETE", path: "entries", label: "ledger:actions.remove" },
  };
  const files: Record<string, unknown> = {
    "ui/remove.form.json": remove,
    "ui/edit.form.json": form,
    "ui/both.table.json": { ...table, edit: { form: "ui/edit.form.json" }, remove: { form: "ui/remove.form.json" } },
    "ui/wrong.table.json": { ...table, remove: { form: "ui/edit.form.json" } },
    "ui/inline.table.json": { ...table, remove: { form } },
  };
  const resolve = (file: string) => resolveSpec("widget", file, (path) => files[path]);

  it("may have no fields, unlike any other form", () => {
    expect(FormSpecSchema.safeParse(remove).success).toBe(true);
    expect(FormSpecSchema.safeParse({ ...remove, submit: { ...remove.submit, method: "POST" } }).success).toBe(false);
  });

  it("is read in beside the edit form", () => {
    expect(resolve("ui/both.table.json")).toMatchObject({
      ok: true,
      spec: { edit: { form }, remove: { form: remove } },
    });
  });

  it("submits a DELETE, from a file or inline", () => {
    expect(resolve("ui/wrong.table.json")).toEqual({
      ok: false,
      reason: "ui/edit.form.json: a table's remove form submits a DELETE",
    });
    expect(resolve("ui/inline.table.json")).toEqual({
      ok: false,
      reason: "ui/inline.table.json: a remove form: a table's remove form submits a DELETE",
    });
  });
});
