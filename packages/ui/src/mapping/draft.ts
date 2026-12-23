import {
  type BlockMapping,
  type Cell,
  type DatasetId,
  datasetOf,
  type FieldSource,
  guessBlock,
  guessFields,
  guessHeaderRow,
  guessNotation,
  guessWide,
  isBlank,
  isWide,
  type LongMapping,
  type Mapping,
  MappingSchema,
  type Notation,
  type WideColumn,
  type WideMapping,
} from "@tansuhq/sdk/tabular";

// The mapping as the wizard edits it: plain functions from one draft to the
// next, so that they are tested without a browser.

export type Table = readonly (readonly Cell[])[];

/** A first mapping for a table, guessed from its headers and cells; `monthTab` when its tab is named as a month. */
export function startDraft(table: Table, dataset: DatasetId, usual: Notation, monthTab = false): Mapping {
  const headerRow = guessHeaderRow(table);
  const long = remap(table, { shape: "long", dataset, headerRow }, usual, monthTab);
  if (!isWide(dataset) || unmapped(long).length === 0) return long;
  const grouped = (table[headerRow - 2] ?? []).filter((cell) => !isBlank(cell)).length > 1;
  const wide = remap(table, { shape: "wide", dataset, headerRow, headerRows: grouped ? 2 : 1 }, usual) as WideMapping;
  const several = ({ columns }: WideMapping | BlockMapping) => Object.values(columns).filter(Boolean).length > 1;
  if (several(wide)) return wide;
  const block = remap(table, { shape: "block", dataset, headerRow }, usual, monthTab) as BlockMapping;
  return several(block) && block.month !== "" ? block : long;
}

/** What the rest of a mapping is guessed from. A dataset that cannot be wide, or a block, is long. */
export type Frame = {
  shape: Mapping["shape"];
  dataset: DatasetId;
  headerRow?: number;
  headerRows?: 1 | 2;
};

/** A mapping guessed again, from another header row or shape, or for another dataset. */
export function remap(table: Table, frame: Frame, usual: Notation, monthTab = false): Mapping {
  const { shape, dataset, headerRow = guessHeaderRow(table), headerRows = 1 } = frame;
  if (shape === "block" && isWide(dataset)) {
    const { month, ...guess } = guessBlock(table, usual);
    return { shape, dataset, ...guess, month: month === "" && monthTab ? null : month };
  }
  if (shape === "wide" && isWide(dataset)) {
    // The group's row is the one above, so the first cannot have it.
    const rows = { headerRow: Math.max(headerRow, headerRows), headerRows };
    const guess = guessWide(table, { dataset, ...rows }, usual) ?? { month: "", columns: {}, notation: usual };
    return { shape, dataset, ...rows, ...guess };
  }
  const fields = guessFields(dataset, table[headerRow - 1] ?? []);
  const notation = guessNotation(table, headerRow, dataset, fields, usual);
  const day = Object.entries(datasetOf(dataset).fields).find(
    ([, { kind }]) => kind === "date" || kind === "month",
  )?.[0];
  if (monthTab && day && !fields[day]) fields[day] = { tab: "month" };
  return { shape: "long", dataset, headerRow, notation, fields };
}

/** Points a field somewhere else; null leaves it out. */
export function withField(mapping: LongMapping, field: string, source: FieldSource | null): LongMapping {
  const { [field]: _old, ...fields } = mapping.fields;
  return { ...mapping, fields: source ? { ...fields, [field]: source } : fields };
}

/** Says what one of a column's words stands for; an empty code forgets it. */
export function withWord(mapping: LongMapping, field: string, word: string, code: string): LongMapping {
  const source = mapping.fields[field];
  if (!source || !("column" in source)) return mapping;
  const { [word]: _old, ...words } = source.words ?? {};
  return withField(mapping, field, { column: source.column, words: code ? { ...words, [word]: code } : words });
}

/** Says what a wide table's column, or a block's label, is about; null leaves it out. */
export const withColumn = <M extends WideMapping | BlockMapping>(
  mapping: M,
  column: string,
  about: WideColumn | null,
): M => ({
  ...mapping,
  columns: { ...mapping.columns, [column]: about },
});

/**
 * What is still to be said before the mapping can make a row: a long one's
 * fields, the columns of a wide one or a block, `month`, or `columns` when it reads none.
 */
export function unmapped(mapping: Mapping): string[] {
  const issues = MappingSchema.safeParse(mapping).error?.issues ?? [];
  const wrong = new Set(issues.map(({ path }) => String(path[1] ?? path[0])));
  if (mapping.shape !== "long") return [...wrong];
  return Object.keys(datasetOf(mapping.dataset).fields).filter((field) => wrong.has(field));
}
