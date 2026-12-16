import { z } from "zod";
import { FORMATS } from "./format.ts";

// The declarative UI spec, version 1 (docs/ui/declarative-spec.md, ADR 0024):
// `kpi`, `chart` (line, bar and area so far), `table`, `form` and `page`. The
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

const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A property of a row in a block's response. */
export const FieldNameSchema = z.string().regex(FIELD, "a field name, such as amount or created_at").max(64);

export const MAX_TABLE_COLUMNS = 12;
/** Rows a cursor-paged table asks for at a time (`limit`). */
export const TABLE_PAGE_SIZE = 50;

export const TableColumnSchema = z.strictObject({
  field: FieldNameSchema,
  label: SpecKeySchema,
  format: z.enum(FORMATS).optional(),
  decimals: z.int().min(0).max(6).optional(),
  align: z.enum(["start", "end"]).optional(),
  /** The user may sort by this column; with `paging: "cursor"` the server sorts. */
  sortable: z.boolean().optional(),
});
export type TableColumn = z.infer<typeof TableColumnSchema>;

export const SortSchema = z.strictObject({ field: FieldNameSchema, direction: z.enum(["asc", "desc"]) });
export type Sort = z.infer<typeof SortSchema>;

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

export const INPUTS = ["text", "textarea", "number", "money", "percent", "date", "month", "select", "toggle"] as const;
export type Input = (typeof INPUTS)[number];

export const MAX_FORM_FIELDS = 24;
export const MAX_OPTIONS = 100;

/** A choice in a static select: a value sent as is, and an i18n label. */
export const OptionSchema = z.strictObject({
  value: z.union([z.string().max(256), z.number()]),
  label: SpecKeySchema,
});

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
  });
export type FormField = z.infer<typeof FormFieldSchema>;

export const FormSpecSchema = z
  .strictObject({
    spec: z.literal(1),
    type: z.literal("form"),
    title: SpecKeySchema,
    fields: z.array(FormFieldSchema).min(1).max(MAX_FORM_FIELDS),
    submit: z.strictObject({
      method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
      path: DataPathSchema,
      label: SpecKeySchema,
    }),
  })
  .check((ctx) => {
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

export const ChartSpecSchema = z.strictObject({
  spec: z.literal(1),
  type: z.literal("chart"),
  title: SpecKeySchema,
  data: DataBindingSchema,
  chart: CartesianChartSchema,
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

export const MAX_PAGE_BLOCKS = 24;

/** A page as written: each block a file in the package or an inline object. */
export const PageSpecFileSchema = z.strictObject({
  spec: z.literal(1),
  type: z.literal("page"),
  title: SpecKeySchema,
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
  try {
    if (kind === "widget") {
      const widget = WidgetSpecSchema.safeParse(load(file));
      return widget.success ? { ok: true, spec: widget.data } : { ok: false, reason: describe(widget.error, file) };
    }
    const page = PageSpecFileSchema.safeParse(load(file));
    if (!page.success) return { ok: false, reason: describe(page.error, file) };
    const blocks = [];
    for (const { block, span } of page.data.blocks) {
      if (typeof block !== "string") {
        blocks.push({ block, ...(span ? { span } : {}) });
        continue;
      }
      const parsed = BlockSpecSchema.safeParse(load(block));
      if (!parsed.success) return { ok: false, reason: describe(parsed.error, block) };
      blocks.push({ block: parsed.data, ...(span ? { span } : {}) });
    }
    return { ok: true, spec: { ...page.data, blocks } };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

/** The response a `kpi` block expects. */
export const KpiDataSchema = z.object({ value: z.number().nullable(), previous: z.number().nullable().optional() });
export type KpiData = z.infer<typeof KpiDataSchema>;

export const MAX_CHART_POINTS = 1000;

/** The response a cartesian `chart` expects: the x values, and each series' values in the same order. */
export const ChartDataSchema = z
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
export type ChartData = z.infer<typeof ChartDataSchema>;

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
