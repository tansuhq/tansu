import { z } from "zod";
import { FORMATS } from "./format.ts";

// The declarative UI spec, version 1 (docs/ui/declarative-spec.md, ADR 0024):
// `kpi`, `chart`, `table`, `form` and `page`. The
// server validates every spec file at boot, the CLI before publishing, and
// the shell trusts what the server sends. Exported from `@tansuhq/ui/spec`
// without React, so the server and the CLI can load it.

const I18N_KEY = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*):[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
export const SpecKeySchema = z.string().regex(I18N_KEY, "an i18n key, <plugin id>:<path>");

const SEGMENT = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*$/;

/** A path under the plugin's own API: relative, no `.`/`..` segment, no query, no scheme. */
export const DataPathSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (path) => path.split("/").every((part) => SEGMENT.test(part) && part !== "." && part !== ".."),
    "a path under the plugin's own API, such as kpi/this-month: no leading slash, no '..', no query, no scheme",
  );

const FilterRefSchema = z.strictObject({ filter: z.string().regex(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)?$/) });
export const ParamSchema = z.union([z.string().max(256), z.number(), z.boolean(), FilterRefSchema]);

export const DataBindingSchema = z.strictObject({
  path: DataPathSchema,
  params: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "a param name"), ParamSchema).optional(),
});
export type DataBinding = z.infer<typeof DataBindingSchema>;

export const KpiSpecSchema = z.strictObject({
  spec: z.literal(1),
  type: z.literal("kpi"),
  title: SpecKeySchema,
  data: DataBindingSchema,
  format: z.enum(FORMATS),
  decimals: z.int().min(0).max(6).optional(),
  good: z.enum(["up", "down"]).optional(),
  caption: SpecKeySchema.optional(),
  empty: SpecKeySchema.optional(),
});
export type KpiSpec = z.infer<typeof KpiSpecSchema>;

const PackageFileSchema = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      !/^[A-Za-z]:/.test(path) &&
      path.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    "a relative path inside the package",
  );

const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A property of a row in a block's response. */
export const FieldNameSchema = z.string().regex(FIELD, "a field name, such as amount or created_at").max(64);

export const MAX_TABLE_COLUMNS = 12;
/** Rows a cursor-paged table asks for at a time (`limit`). */
export const TABLE_PAGE_SIZE = 50;

export const MAX_OPTIONS = 100;

/** A choice in a static select, or a named value in a table: the value as the API has it, and an i18n label. */
export const OptionSchema = z.strictObject({
  value: z.union([z.string().max(256), z.number()]),
  label: SpecKeySchema,
});

export const TableColumnSchema = z.strictObject({
  field: FieldNameSchema,
  label: SpecKeySchema,
  format: z.enum(FORMATS).optional(),
  decimals: z.int().min(0).max(6).optional(),
  align: z.enum(["start", "end"]).optional(),
  /** The user may sort by this column; with `paging: "cursor"` the server sorts. */
  sortable: z.boolean().optional(),
  /** What to show for each value of a fixed set, such as a kind; another value shows as it is. */
  values: z.array(OptionSchema).min(1).max(MAX_OPTIONS).optional(),
});
export type TableColumn = z.infer<typeof TableColumnSchema>;

export const SortSchema = z.strictObject({ field: FieldNameSchema, direction: z.enum(["asc", "desc"]) });
export type Sort = z.infer<typeof SortSchema>;

export const INPUTS = ["text", "textarea", "number", "money", "percent", "date", "month", "select", "toggle"] as const;
export type Input = (typeof INPUTS)[number];

export const MAX_FORM_FIELDS = 24;

export const FormFieldSchema = z
  .strictObject({
    name: FieldNameSchema,
    label: SpecKeySchema,
    input: z.enum(INPUTS),
    required: z.boolean().optional(),
    /** `text` and `textarea`: the most characters. */
    maxLength: z.int().min(1).max(10_000).optional(),
    /** `number`, `money` and `percent`: bounds in the value sent (minor units, a rate). */
    min: z.number().optional(),
    max: z.number().optional(),
    /** `select`: static choices, or a path under the plugin's API answering `{ value, label }[]`. */
    options: z
      .union([z.array(OptionSchema).min(1).max(MAX_OPTIONS), z.strictObject({ path: DataPathSchema })])
      .optional(),
    /** What a new row starts with: `today` for a date, `this-month` for a month, a value for static options. */
    default: OptionSchema.shape.value.optional(),
    help: SpecKeySchema.optional(),
  })
  .check((ctx) => {
    const field = ctx.value;
    const issue = (key: string, message: string) =>
      ctx.issues.push({ code: "custom", input: field, path: [key], message });
    if ((field.input === "select") !== (field.options !== undefined))
      issue("options", "a select has options, and only a select");
    if (field.maxLength !== undefined && field.input !== "text" && field.input !== "textarea")
      issue("maxLength", "only for text and textarea");
    const numeric = field.input === "number" || field.input === "money" || field.input === "percent";
    if ((field.min !== undefined || field.max !== undefined) && !numeric)
      issue("min", "only for number, money and percent");
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) issue("max", "below min");
    const starts: Partial<Record<Input, readonly unknown[]>> = {
      date: ["today"],
      month: ["this-month"],
      select: Array.isArray(field.options) ? field.options.map(({ value }) => value) : [],
    };
    if (field.default !== undefined && !starts[field.input]?.includes(field.default))
      issue("default", "today for a date, this-month for a month, or one of a select's static options");
  });
export type FormField = z.infer<typeof FormFieldSchema>;

export const FormSpecSchema = z
  .strictObject({
    spec: z.literal(1),
    type: z.literal("form"),
    title: SpecKeySchema,
    /** At least one, except in a DELETE: removing a row may ask nothing. */
    fields: z.array(FormFieldSchema).max(MAX_FORM_FIELDS),
    submit: z.strictObject({
      method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
      path: DataPathSchema,
      label: SpecKeySchema,
    }),
  })
  .check((ctx) => {
    if (ctx.value.fields.length === 0 && ctx.value.submit.method !== "DELETE")
      ctx.issues.push({
        code: "custom",
        input: [],
        path: ["fields"],
        message: "no fields, which only a DELETE allows",
      });
    const names = ctx.value.fields.map((field) => field.name);
    names.forEach((name, index) => {
      if (names.indexOf(name) !== index || name === "id" || name === "version")
        ctx.issues.push({
          code: "custom",
          input: name,
          path: ["fields", index, "name"],
          message: "a repeated name, or id or version, which the shell sends itself",
        });
    });
  });
export type FormSpec = z.infer<typeof FormSpecSchema>;

export const TableSpecSchema = z
  .strictObject({
    spec: z.literal(1),
    type: z.literal("table"),
    title: SpecKeySchema,
    data: DataBindingSchema,
    columns: z.array(TableColumnSchema).min(1).max(MAX_TABLE_COLUMNS),
    sort: SortSchema.optional(),
    paging: z.enum(["none", "cursor"]).optional(),
    empty: SpecKeySchema.optional(),
    /** A form that edits a row, opened in a dialog: a file in the package, or inline. */
    edit: z.strictObject({ form: z.union([PackageFileSchema, FormSpecSchema]) }).optional(),
    /** The same for a form that removes one: its submit is a DELETE. */
    remove: z.strictObject({ form: z.union([PackageFileSchema, FormSpecSchema]) }).optional(),
  })
  .check((ctx) => {
    const { columns, sort } = ctx.value;
    const fields = columns.map((column) => column.field);
    fields.forEach((field, index) => {
      if (fields.indexOf(field) !== index)
        ctx.issues.push({
          code: "custom",
          input: field,
          path: ["columns", index, "field"],
          message: "a repeated column",
        });
    });
    if (sort && !fields.includes(sort.field))
      ctx.issues.push({
        code: "custom",
        input: sort.field,
        path: ["sort", "field"],
        message: "not one of the columns",
      });
  });
export type TableSpec = z.infer<typeof TableSpecSchema>;

type RowForm = "edit" | "remove";

/** The form a table opens on a row, once `resolveSpec` read its file in: what the shell receives. */
export function rowForm(spec: Pick<TableSpec, RowForm>, kind: RowForm): FormSpec | null {
  const form = spec[kind]?.form;
  return form && typeof form === "object" ? form : null;
}

/** Colour roles a series may name (docs/theming.md, Colour roles). */
export const ROLES = [
  "good",
  "bad",
  "bad-soft",
  "ink",
  "neutral",
  "id-1",
  "id-2",
  "id-3",
  "id-4",
  "id-5",
  "id-6",
  "id-7",
  "id-8",
  "id-9",
] as const;
export type Role = (typeof ROLES)[number];

export const MAX_CHART_SERIES = 12;

const AxisSchema = z.strictObject({ format: z.enum(FORMATS), decimals: z.int().min(0).max(6).optional() });

export const ChartSeriesSchema = z.strictObject({
  key: FieldNameSchema,
  label: SpecKeySchema,
  role: z.enum(ROLES),
  /** Series with the same stack id pile up. */
  stack: z
    .string()
    .regex(/^[a-z][A-Za-z0-9-]{0,31}$/, "a stack id, such as total")
    .optional(),
  axis: z.enum(["left", "right"]).optional(),
  /** `line` over a bar chart. */
  kind: z.enum(["line", "bar"]).optional(),
  dashed: z.boolean().optional(),
});
export type ChartSeries = z.infer<typeof ChartSeriesSchema>;

export const CartesianChartSchema = z
  .strictObject({
    kind: z.enum(["line", "bar", "area"]),
    x: z.strictObject({ format: z.enum(FORMATS).optional() }).optional(),
    y: AxisSchema,
    y2: AxisSchema.optional(),
    series: z.array(ChartSeriesSchema).min(1).max(MAX_CHART_SERIES),
    /** A series key that gets a least-squares trend line. */
    trend: FieldNameSchema.optional(),
  })
  .check((ctx) => {
    const { series, trend, y2 } = ctx.value;
    const keys = series.map((item) => item.key);
    const issue = (path: (string | number)[], message: string) =>
      ctx.issues.push({ code: "custom", input: ctx.value, path, message });
    keys.forEach((key, index) => {
      if (keys.indexOf(key) !== index) issue(["series", index, "key"], "a repeated series");
    });
    series.forEach((item, index) => {
      if (item.axis === "right" && !y2) issue(["series", index, "axis"], "a right axis needs y2");
    });
    if (y2 && !series.some((item) => item.axis === "right")) issue(["y2"], "no series uses the right axis");
    if (trend !== undefined && !keys.includes(trend)) issue(["trend"], "not one of the series");
  });
export type CartesianChart = z.infer<typeof CartesianChartSchema>;

/** One colour role for every item, or `identity`: `id-1`… by each item's `order`, `neutral` past nine. */
const ItemRoleSchema = z.enum([...ROLES, "identity"]);
export type ItemRole = z.infer<typeof ItemRoleSchema>;

export const PieChartSchema = z.strictObject({
  kind: z.literal("pie"),
  role: ItemRoleSchema,
  format: z.enum(FORMATS),
  decimals: z.int().min(0).max(6).optional(),
  donut: z.boolean().optional(),
});
export const TreemapChartSchema = z.strictObject({
  kind: z.literal("treemap"),
  role: ItemRoleSchema,
  format: z.enum(FORMATS),
  decimals: z.int().min(0).max(6).optional(),
});
export const SankeyChartSchema = z.strictObject({
  kind: z.literal("sankey"),
  role: ItemRoleSchema,
  format: z.enum(FORMATS),
  decimals: z.int().min(0).max(6).optional(),
});
export type PieChart = z.infer<typeof PieChartSchema>;
export type TreemapChart = z.infer<typeof TreemapChartSchema>;
export type SankeyChart = z.infer<typeof SankeyChartSchema>;

export const ChartSchema = z.union([CartesianChartSchema, PieChartSchema, TreemapChartSchema, SankeyChartSchema]);
export type Chart = z.infer<typeof ChartSchema>;

export const ChartSpecSchema = z.strictObject({
  spec: z.literal(1),
  type: z.literal("chart"),
  title: SpecKeySchema,
  data: DataBindingSchema,
  chart: ChartSchema,
  empty: SpecKeySchema.optional(),
});
export type ChartSpec = z.infer<typeof ChartSpecSchema>;

/** A block a page can show. */
export const BlockSpecSchema = z.discriminatedUnion("type", [
  KpiSpecSchema,
  ChartSpecSchema,
  TableSpecSchema,
  FormSpecSchema,
]);
export type BlockSpec = z.infer<typeof BlockSpecSchema>;

const COLUMNS = z.int().min(1).max(12);
export const SpanSchema = z.strictObject({ sm: COLUMNS.optional(), md: COLUMNS.optional(), lg: COLUMNS.optional() });
export type Span = z.infer<typeof SpanSchema>;

export const MAX_PAGE_BLOCKS = 24;
export const MAX_PAGE_FILTERS = 6;

/** A filter's id, the first part of its references: `period` in `period.from`. */
const FilterIdSchema = z
  .string()
  .regex(/^[a-z][A-Za-z0-9]*$/, "a filter id, such as period")
  .max(32);

/** Two months, both included. Without a `default` it starts open at both ends. */
export const MonthRangeFilterSchema = z.strictObject({
  id: FilterIdSchema,
  input: z.literal("month-range"),
  label: SpecKeySchema.optional(),
  /** The months it starts with: the last so many, the current one included. */
  default: z.strictObject({ last: z.int().min(1).max(600) }).optional(),
});
/** One choice, or none of them. */
export const SelectFilterSchema = z
  .strictObject({
    id: FilterIdSchema,
    input: z.literal("select"),
    label: SpecKeySchema,
    options: z.union([z.array(OptionSchema).min(1).max(MAX_OPTIONS), z.strictObject({ path: DataPathSchema })]),
    default: OptionSchema.shape.value.optional(),
  })
  .check((ctx) => {
    const { options, default: start } = ctx.value;
    if (start !== undefined && Array.isArray(options) && !options.some(({ value }) => value === start))
      ctx.issues.push({ code: "custom", input: start, path: ["default"], message: "not one of the options" });
  });
export const PageFilterSchema = z.discriminatedUnion("input", [MonthRangeFilterSchema, SelectFilterSchema]);
export type PageFilter = z.infer<typeof PageFilterSchema>;

/** The names a param can refer to: `period.from` and `period.to`, or `category.value`. */
export const filterRefs = ({ id, input }: PageFilter): string[] =>
  input === "month-range" ? [`${id}.from`, `${id}.to`] : [`${id}.value`];

/** The first reference in a page's blocks to a filter the page lacks, or null. */
function unknownFilter(page: PageSpec): string | null {
  const known = new Set((page.filters ?? []).flatMap(filterRefs));
  for (const { block } of page.blocks) {
    if (block.type === "form") continue;
    for (const value of Object.values(block.data.params ?? {}))
      if (typeof value === "object" && !known.has(value.filter)) return value.filter;
  }
  return null;
}

/** A page as written: each block a file in the package or an inline object. */
export const PageSpecFileSchema = z.strictObject({
  spec: z.literal(1),
  type: z.literal("page"),
  title: SpecKeySchema,
  filters: z
    .array(PageFilterSchema)
    .max(MAX_PAGE_FILTERS)
    .refine((filters) => new Set(filters.map(({ id }) => id)).size === filters.length, "two filters share an id")
    .optional(),
  blocks: z
    .array(z.strictObject({ block: z.union([PackageFileSchema, BlockSpecSchema]), span: SpanSchema.optional() }))
    .min(1)
    .max(MAX_PAGE_BLOCKS),
});

/** A page with every block file read in: what the shell receives. */
export const PageSpecSchema = PageSpecFileSchema.extend({
  blocks: z
    .array(z.strictObject({ block: BlockSpecSchema, span: SpanSchema.optional() }))
    .min(1)
    .max(MAX_PAGE_BLOCKS),
});
export type PageSpec = z.infer<typeof PageSpecSchema>;

/** A Home widget: any block but `page` and `form`. */
export const WidgetSpecSchema = z.discriminatedUnion("type", [KpiSpecSchema, ChartSpecSchema, TableSpecSchema]);
export type WidgetSpec = z.infer<typeof WidgetSpecSchema>;

export type ResolvedSpec = { ok: true; spec: PageSpec | WidgetSpec } | { ok: false; reason: string };

const describe = (error: z.ZodError, file: string) => {
  const issue = error.issues[0];
  const at = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
  return `${file}${at}: ${issue?.message ?? "invalid"}`;
};

/**
 * Reads and validates a page or widget spec file, reading a page's block
 * files through `read` (a path relative to the package, parsed JSON back;
 * it throws for a missing or unreadable file). Never throws itself.
 */
export function resolveSpec(kind: "page" | "widget", file: string, read: (path: string) => unknown): ResolvedSpec {
  const load = (path: string): unknown => {
    try {
      return read(path);
    } catch (error) {
      throw new Error(`${path}: ${error instanceof Error ? error.message : "unreadable"}`);
    }
  };
  // A table's row forms, their files read in; a problem names the form's file.
  const readForm = (form: string | FormSpec, kind: RowForm): FormSpec => {
    const parsed = FormSpecSchema.safeParse(typeof form === "string" ? load(form) : form);
    const name = typeof form === "string" ? form : `${file}: a ${kind} form`;
    if (!parsed.success) throw new Error(describe(parsed.error, name));
    if (kind === "remove" && parsed.data.submit.method !== "DELETE")
      throw new Error(`${name}: a table's remove form submits a DELETE`);
    return parsed.data;
  };
  const withForm = <T extends { type: string }>(block: T): T => {
    if (block.type !== "table") return block;
    const { edit, remove } = block as unknown as TableSpec;
    return {
      ...block,
      ...(edit ? { edit: { form: readForm(edit.form, "edit") } } : {}),
      ...(remove ? { remove: { form: readForm(remove.form, "remove") } } : {}),
    };
  };
  try {
    if (kind === "widget") {
      const widget = WidgetSpecSchema.safeParse(load(file));
      return widget.success
        ? { ok: true, spec: withForm(widget.data) }
        : { ok: false, reason: describe(widget.error, file) };
    }
    const page = PageSpecFileSchema.safeParse(load(file));
    if (!page.success) return { ok: false, reason: describe(page.error, file) };
    const blocks = [];
    for (const { block, span } of page.data.blocks) {
      if (typeof block !== "string") {
        blocks.push({ block: withForm(block), ...(span ? { span } : {}) });
        continue;
      }
      const parsed = BlockSpecSchema.safeParse(load(block));
      if (!parsed.success) return { ok: false, reason: describe(parsed.error, block) };
      blocks.push({ block: withForm(parsed.data), ...(span ? { span } : {}) });
    }
    const spec = { ...page.data, blocks };
    const missing = unknownFilter(spec);
    if (missing !== null) return { ok: false, reason: `${file}: a param names ${missing}, a filter the page lacks` };
    return { ok: true, spec };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

/** The response a `kpi` block expects. */
export const KpiDataSchema = z.object({ value: z.number().nullable(), previous: z.number().nullable().optional() });
export type KpiData = z.infer<typeof KpiDataSchema>;

export const MAX_CHART_POINTS = 1000;

/** The response a cartesian `chart` expects: the x values, and each series' values in the same order. */
export const CartesianDataSchema = z
  .object({
    x: z.array(z.union([z.string().max(64), z.number()])).max(MAX_CHART_POINTS),
    series: z.array(z.object({ key: z.string(), values: z.array(z.number().nullable()) })).max(MAX_CHART_SERIES * 2),
  })
  .check((ctx) => {
    ctx.value.series.forEach((series, index) => {
      if (series.values.length !== ctx.value.x.length)
        ctx.issues.push({
          code: "custom",
          input: series.values,
          path: ["series", index, "values"],
          message: "one value per x",
        });
    });
  });
export type CartesianData = z.infer<typeof CartesianDataSchema>;

export const MAX_CHART_ITEMS = 200;

/** Creation order, from 1: it picks an item's identity hue, so new items never move old colours. */
const OrderSchema = z.int().min(1).optional();
const ItemSchema = z.object({
  key: z.string().max(64),
  label: z.string().max(200),
  value: z.number(),
  order: OrderSchema,
});

const uniqueKeys = (keys: readonly string[], path: string, ctx: { issues: unknown[] }) => {
  keys.forEach((key, index) => {
    if (keys.indexOf(key) !== index)
      (ctx.issues as object[]).push({
        code: "custom",
        input: key,
        path: [path, index, "key"],
        message: "a repeated key",
      });
  });
};

/** The response a `pie` expects. */
export const PieDataSchema = z.object({ items: z.array(ItemSchema).max(MAX_CHART_ITEMS) }).check((ctx) =>
  uniqueKeys(
    ctx.value.items.map((item) => item.key),
    "items",
    ctx,
  ),
);
export type PieData = z.infer<typeof PieDataSchema>;

/** The response a `treemap` expects: items with their children, one level deep. */
export const TreemapDataSchema = z
  .object({
    items: z
      .array(
        ItemSchema.extend({
          children: z
            .array(ItemSchema.omit({ order: true }))
            .max(MAX_CHART_ITEMS)
            .optional(),
        }),
      )
      .max(MAX_CHART_ITEMS),
  })
  .check((ctx) =>
    uniqueKeys(
      ctx.value.items.map((item) => item.key),
      "items",
      ctx,
    ),
  );
export type TreemapData = z.infer<typeof TreemapDataSchema>;

/** The response a `sankey` expects: nodes, and links between two different nodes. */
export const SankeyDataSchema = z
  .object({
    nodes: z.array(ItemSchema.omit({ value: true })).max(MAX_CHART_ITEMS),
    links: z
      .array(z.object({ source: z.string(), target: z.string(), value: z.number().nonnegative() }))
      .max(MAX_CHART_ITEMS * 4),
  })
  .check((ctx) => {
    const keys = ctx.value.nodes.map((node) => node.key);
    uniqueKeys(keys, "nodes", ctx);
    const known = new Set(keys);
    ctx.value.links.forEach((link, index) => {
      if (!known.has(link.source) || !known.has(link.target) || link.source === link.target)
        ctx.issues.push({
          code: "custom",
          input: link,
          path: ["links", index],
          message: "a link joins two different nodes",
        });
    });
  });
export type SankeyData = z.infer<typeof SankeyDataSchema>;

export type ChartData = CartesianData | PieData | TreemapData | SankeyData;

/** The response shape for a chart kind. */
export function chartDataSchema(kind: Chart["kind"]): z.ZodType<ChartData> {
  switch (kind) {
    case "pie":
      return PieDataSchema;
    case "treemap":
      return TreemapDataSchema;
    case "sankey":
      return SankeyDataSchema;
    default:
      return CartesianDataSchema;
  }
}

export const MAX_TABLE_ROWS = 500;

/** The response a `table` block expects: rows with an `id`, and the next page's cursor. */
export const TableDataSchema = z.object({
  rows: z.array(z.looseObject({ id: z.union([z.string(), z.number()]) })).max(MAX_TABLE_ROWS),
  nextCursor: z.string().max(512).nullable().optional(),
});
export type TableData = z.infer<typeof TableDataSchema>;

/** What a select's `options.path` answers: user data, shown as is. */
export const OptionsDataSchema = z
  .array(z.object({ value: z.union([z.string().max(256), z.number()]), label: z.string().max(200) }))
  .max(1000);
export type OptionsData = z.infer<typeof OptionsDataSchema>;

/** A `422` from a form's submit: the fields it refused, each with an i18n key (the plugin's, or the shell's `validation.*`). */
export const FieldErrorsSchema = z.object({
  error: z.object({
    code: z.literal("validation"),
    fields: z.record(z.string(), z.string().regex(/^[A-Za-z0-9:._-]{1,200}$/, "an i18n key")),
  }),
});

/** What an endpoint answers when an optional contract it needs is missing. */
export const UnavailableSchema = z.object({ unavailable: SpecKeySchema });

/**
 * The URL a block's data comes from: `/api/p/<plugin>/<path>?<params>`, with
 * `filters` filling filter references (a missing one drops the param). Throws
 * for a path that would leave the plugin's own API.
 */
export function dataUrl(plugin: string, binding: DataBinding, filters: Readonly<Record<string, string>> = {}): string {
  const path = DataPathSchema.safeParse(binding.path);
  if (!path.success) throw new TypeError(`data: ${binding.path} is not a path under the plugin's API`);
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(binding.params ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (typeof value === "object") {
      const filled = filters[value.filter];
      if (filled !== undefined) query.set(name, filled);
    } else {
      query.set(name, String(value));
    }
  }
  const search = query.toString();
  const encoded = path.data
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `/api/p/${encodeURIComponent(plugin)}/${encoded}${search ? `?${search}` : ""}`;
}
export * from "./layout.ts";
