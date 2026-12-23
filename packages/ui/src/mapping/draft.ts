import {
  type Cell,
  type DatasetId,
  datasetOf,
  type FieldSource,
  guessFields,
  guessHeaderRow,
  guessNotation,
  type Mapping,
  MappingSchema,
  type Notation,
} from "@tansuhq/sdk/tabular";

// The mapping as the wizard edits it: plain functions from one draft to the
// next, so that they are tested without a browser.

export type Table = readonly (readonly Cell[])[];

/** A first mapping for a table, guessed from its headers and cells. */
export function startDraft(table: Table, dataset: DatasetId, usual: Notation): Mapping {
  return withHeader(table, dataset, guessHeaderRow(table), usual);
}

/** A mapping guessed again from another header row, or for another dataset. */
export function withHeader(table: Table, dataset: DatasetId, headerRow: number, usual: Notation): Mapping {
  const fields = guessFields(dataset, table[headerRow - 1] ?? []);
  const notation = guessNotation(table, headerRow, dataset, fields, usual);
  return { shape: "long", dataset, headerRow, notation, fields };
}

/** Points a field somewhere else; null leaves it out. */
export function withField(mapping: Mapping, field: string, source: FieldSource | null): Mapping {
  const { [field]: _old, ...fields } = mapping.fields;
  return { ...mapping, fields: source ? { ...fields, [field]: source } : fields };
}

/** Says what one of a column's words stands for; an empty code forgets it. */
export function withWord(mapping: Mapping, field: string, word: string, code: string): Mapping {
  const source = mapping.fields[field];
  if (!source || !("column" in source)) return mapping;
  const { [word]: _old, ...words } = source.words ?? {};
  return withField(mapping, field, { column: source.column, words: code ? { ...words, [word]: code } : words });
}

/** The fields still to be pointed at something before the mapping can make a row. */
export function unmapped(mapping: Mapping): string[] {
  const { error } = MappingSchema.safeParse(mapping);
  const fields = (error?.issues ?? []).filter(({ path }) => path[0] === "fields").map(({ path }) => String(path[1]));
  return Object.keys(datasetOf(mapping.dataset).fields).filter((field) => fields.includes(field));
}
