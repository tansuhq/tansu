import { z } from "zod";
import { nameKey } from "../rows.ts";
import { DATASET_IDS, type DatasetId, datasetOf } from "./datasets.ts";

// How a table fills a dataset, as data: the wizard writes it, a connector
// stores it, `mapTable` applies it. Columns go by their header's text, never
// by position, so a column inserted in the sheet changes nothing.

const HeaderSchema = z.string().trim().min(1).max(200);

const FieldSourceSchema = z.union([
  z.strictObject({
    column: HeaderSchema,
    /** For a choice: the source's words, and the code each one stands for. */
    words: z.record(z.string().max(200), z.string().max(50)).optional(),
  }),
  /** The same for every row: the account a bank's file is about. */
  z.strictObject({ value: z.string().trim().min(1).max(200) }),
]);
export type FieldSource = z.infer<typeof FieldSourceSchema>;

const LongMappingSchema = z.strictObject({
  shape: z.literal("long"),
  dataset: z.enum(DATASET_IDS as [DatasetId, ...DatasetId[]]),
  /** The row the headers are in, from 1; whatever is above it is ignored. */
  headerRow: z.int().min(1).max(100),
  notation: z.strictObject({ decimal: z.enum([",", "."]), dates: z.enum(["dmy", "mdy"]) }),
  fields: z.record(z.string(), FieldSourceSchema),
  /** The source writes spending as negative, as a bank does. */
  flip: z.boolean().optional(),
  /** Leave out rows below zero, once flipped: what came in, in a bank's file. */
  onlyPositive: z.boolean().optional(),
});

export const MappingSchema = LongMappingSchema.superRefine(({ dataset, fields }, ctx) => {
  const known = datasetOf(dataset).fields;
  const wrong = (field: string, message: string) => ctx.addIssue({ code: "custom", message, path: ["fields", field] });
  for (const [name, source] of Object.entries(fields)) {
    const field = Object.hasOwn(known, name) ? known[name] : undefined;
    if (!field) wrong(name, "not a field of this dataset");
    else if ("value" in source && field.kind === "choice" && !field.choices?.includes(source.value))
      wrong(name, "not one of the choices");
    else if ("value" in source && field.kind !== "choice" && field.kind !== "text") wrong(name, "needs a column");
  }
  for (const [name, { required }] of Object.entries(known))
    if (required && !Object.hasOwn(fields, name)) wrong(name, "required");
  if (dataset === "investments" && !fields.amount && !fields.price) wrong("amount", "required, or a price");
});
export type Mapping = z.infer<typeof MappingSchema>;

/** The columns of a header row that have a name, each once: a second `Amount` is `Amount (2)`. */
export function columnsOf(header: readonly unknown[]): { name: string; index: number }[] {
  const seen = new Map<string, number>();
  return header.flatMap((cell, index) => {
    const text = cell === null || cell === undefined ? "" : String(cell).replace(/\s+/g, " ").trim();
    if (text === "") return [];
    const count = (seen.get(nameKey(text)) ?? 0) + 1;
    seen.set(nameKey(text), count);
    return [{ name: count === 1 ? text : `${text} (${count})`, index }];
  });
}
