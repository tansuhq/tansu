import { z } from "zod";
import { nameKey } from "../rows.ts";
import { DATASET_IDS, type DatasetId, datasetOf, WIDE_DATASETS, type WideDatasetId } from "./datasets.ts";

// How a table fills a dataset, as data: the wizard writes it, a connector
// stores it, `mapTable` applies it. Columns go by their header's text, never
// by position, so a column inserted in the sheet changes nothing.

const HeaderSchema = z.string().trim().min(1).max(200);
const NotationSchema = z.strictObject({ decimal: z.enum([",", "."]), dates: z.enum(["dmy", "mdy"]) });
/** The row the headers are in, from 1; whatever is above it is ignored. */
const HeaderRowSchema = z.int().min(1).max(100);
const signs = {
  /** The source writes spending as negative, as a bank does. */
  flip: z.boolean().optional(),
  /** Leave out rows below zero, once flipped: what came in, in a bank's file. */
  onlyPositive: z.boolean().optional(),
};

const FieldSourceSchema = z.union([
  z.strictObject({
    column: HeaderSchema,
    /** For a choice: the source's words, and the code each one stands for. */
    words: z.record(z.string().max(200), z.string().max(50)).optional(),
  }),
  /** The same for every row: the account a bank's file is about. */
  z.strictObject({ value: z.string().trim().min(1).max(200) }),
  /** The month the tab is named after, for a day or a month the table does not write. */
  z.strictObject({ tab: z.literal("month") }),
]);
export type FieldSource = z.infer<typeof FieldSourceSchema>;

/** One row per entry. */
const LongMappingSchema = z.strictObject({
  shape: z.literal("long"),
  dataset: z.enum(DATASET_IDS as [DatasetId, ...DatasetId[]]),
  headerRow: HeaderRowSchema,
  notation: NotationSchema,
  fields: z.record(z.string(), FieldSourceSchema),
  ...signs,
});
export type LongMapping = z.infer<typeof LongMappingSchema>;

const WideColumnSchema = z.strictObject({
  /** The category, source, account or debt the column is about. */
  name: z.string().trim().min(1).max(200),
  /** Which of its amounts the column holds; without it, the dataset's own. */
  field: z.string().max(50).optional(),
  /** Its kind or class, where the dataset has one. */
  choice: z.string().max(50).optional(),
});
export type WideColumn = z.infer<typeof WideColumnSchema>;

/** One row per month, and a column for each category, source, account or debt. */
const WideMappingSchema = z.strictObject({
  shape: z.literal("wide"),
  dataset: z.enum(Object.keys(WIDE_DATASETS) as [WideDatasetId, ...WideDatasetId[]]),
  headerRow: HeaderRowSchema,
  /** 2 when the row above the headers groups them: a name over several columns. */
  headerRows: z.literal([1, 2]),
  notation: NotationSchema,
  /** The column the month is in. */
  month: HeaderSchema,
  /** Every other column: what it is about, or null for one left out on purpose, such as a total. */
  columns: z.record(HeaderSchema, WideColumnSchema.nullable()),
  ...signs,
});
export type WideMapping = z.infer<typeof WideMappingSchema>;

/** Labels with their value beside them, one for each category, source, account or debt, all of one month. */
const BlockMappingSchema = z.strictObject({
  shape: z.literal("block"),
  dataset: WideMappingSchema.shape.dataset,
  notation: NotationSchema,
  /** The label the month is beside; null for the month the tab is named after. */
  month: HeaderSchema.nullable(),
  /** The labels, as a wide table's columns. The others in the tab are ignored. */
  columns: WideMappingSchema.shape.columns,
  ...signs,
});
export type BlockMapping = z.infer<typeof BlockMappingSchema>;

type Wrong = (path: (string | number)[], message: string) => void;

function checkLong({ dataset, fields }: LongMapping, wrong: Wrong) {
  const known = datasetOf(dataset).fields;
  for (const [name, source] of Object.entries(fields)) {
    const field = Object.hasOwn(known, name) ? known[name] : undefined;
    if (!field) wrong(["fields", name], "not a field of this dataset");
    else if ("tab" in source && field.kind !== "date" && field.kind !== "month")
      wrong(["fields", name], "not a day or a month");
    else if ("value" in source && field.kind === "choice" && !field.choices?.includes(source.value))
      wrong(["fields", name], "not one of the choices");
    else if ("value" in source && field.kind !== "choice" && field.kind !== "text")
      wrong(["fields", name], "needs a column");
  }
  for (const [name, { required }] of Object.entries(known))
    if (required && !Object.hasOwn(fields, name)) wrong(["fields", name], "required");
  if (dataset === "investments" && !fields.amount && !fields.price) wrong(["fields", "amount"], "required, or a price");
}

/**
 * What the columns about one name say together: its amounts, where two columns of the same one add up,
 * and its kind or class from whichever has it.
 */
export function byName({ dataset, columns }: Pick<WideMapping, "dataset" | "columns">) {
  const names = new Map<string, { name: string; choice?: string; parts: { column: string; field: string }[] }>();
  for (const [column, about] of Object.entries(columns)) {
    if (!about) continue;
    const key = nameKey(about.name);
    const one = names.get(key) ?? { name: about.name, parts: [] };
    names.set(key, one);
    one.parts.push({ column, field: about.field ?? datasetOf(dataset).value });
    if (about.choice && !one.choice) one.choice = about.choice;
  }
  return [...names.values()];
}

function checkWide({ dataset, columns }: Pick<WideMapping, "dataset" | "columns">, wrong: Wrong) {
  const { choice, amounts } = WIDE_DATASETS[dataset];
  const { fields, value } = datasetOf(dataset);
  for (const [column, about] of Object.entries(columns)) {
    if (about?.field && !(amounts as readonly string[]).includes(about.field))
      wrong(["columns", column], "not an amount of this dataset");
    if (about?.choice && !(choice && fields[choice]?.choices?.includes(about.choice)))
      wrong(["columns", column], "not one of the choices");
  }
  const names = byName({ dataset, columns });
  if (names.length === 0) wrong(["columns"], "at least one column");
  for (const { choice: chosen, parts } of names) {
    const main = parts.find(({ field }) => field === value);
    if (!main) wrong(["columns", parts[0]?.column as string], `no column has its ${value}`);
    else if (choice && fields[choice]?.required && !chosen) wrong(["columns", main.column], `${choice} required`);
  }
}

export const MappingSchema = z
  .discriminatedUnion("shape", [LongMappingSchema, WideMappingSchema, BlockMappingSchema])
  .superRefine((mapping, ctx) => {
    const wrong: Wrong = (path, message) => ctx.addIssue({ code: "custom", message, path });
    if (mapping.shape === "long") checkLong(mapping, wrong);
    else checkWide(mapping, wrong);
  });
export type Mapping = z.infer<typeof MappingSchema>;

/** The columns of a header row that have a name, each once: a second `Amount` is `Amount (2)`. */
export function columnsOf(header: readonly unknown[]): { name: string; index: number }[] {
  const seen = new Map<string, number>();
  return header.flatMap((cell, index) => {
    const text = headerText(cell);
    if (text === "") return [];
    const count = (seen.get(nameKey(text)) ?? 0) + 1;
    seen.set(nameKey(text), count);
    return [{ name: count === 1 ? text : `${text} (${count})`, index }];
  });
}

const headerText = (cell: unknown) =>
  cell === null || cell === undefined ? "" : String(cell).replace(/\s+/g, " ").trim();

export type HeaderColumn = {
  /** What a mapping calls the column. */
  name: string;
  index: number;
  /** The header's own text, and the group over it when there are two rows. */
  text: string;
  group: string;
};

/**
 * A table's columns as a mapping names them. With two header rows the upper
 * one's text spreads over the empty cells on its right, as a merged cell
 * reads, and a column is `group: header`.
 */
export function headerOf(
  table: readonly (readonly unknown[])[],
  { headerRow, headerRows = 1 }: { headerRow: number; headerRows?: 1 | 2 },
): HeaderColumn[] {
  const lower = table[headerRow - 1] ?? [];
  const upper = headerRows === 2 ? (table[headerRow - 2] ?? []) : [];
  let group = "";
  const cells = Array.from({ length: Math.max(lower.length, upper.length) }, (_, index) => {
    group = headerText(upper[index]) || group;
    const text = headerText(lower[index]);
    return { text, group, whole: [group, text].filter(Boolean).join(": ") };
  });
  return columnsOf(cells.map(({ whole }, index) => (hasOwnText(lower, upper, index) ? whole : ""))).map(
    ({ name, index }) => ({ name, index, text: cells[index]?.text ?? "", group: cells[index]?.group ?? "" }),
  );
}

/** A column with no text of its own in either row is an empty one, whatever the group before it. */
const hasOwnText = (lower: readonly unknown[], upper: readonly unknown[], index: number) =>
  headerText(lower[index]) !== "" || headerText(upper[index]) !== "";
