import { nameKey } from "@tansuhq/sdk";
import {
  decodeText,
  headerOf,
  type LongMapping,
  type MappedTable,
  type Mapping,
  mapTable,
  notationOf,
  parseCsv,
  type WideMapping,
} from "@tansuhq/sdk/tabular";
import { startDraft, type Table, unmapped } from "@tansuhq/ui/mapping";
import type { Setup } from "../routes.ts";
import type { Source } from "../sources.ts";

// A file on its way in: what the user chose so far.

export type Draft = {
  fileName: string;
  table: Table;
  /** The import the file continues; null for a new one. */
  source: Source | null;
  name: string;
  mapping: Mapping;
};

/** A bigger file would freeze the page; a bank's yearly export is a hundredth of it. */
export const MAX_BYTES = 20 * 1024 * 1024;

const guess = (table: Table, setup: Setup) =>
  startDraft(table, setup.datasets[0] ?? "expenses", notationOf(setup.numberLocale));

/** Reads a file into a new import; an i18n key says why it cannot. */
export function openFile(fileName: string, bytes: Uint8Array, setup: Setup): Draft | string {
  if (bytes.length > MAX_BYTES) return "csv:errors.tooBig";
  // A workbook is a zip: renaming it does not make it text.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return "csv:errors.workbook";
  const { rows } = parseCsv(decodeText(bytes));
  if (rows.length < 2) return "csv:errors.empty";
  const name = fileName.replace(/\.\w+$/, "").slice(0, 100);
  return { fileName, table: rows, source: null, name, mapping: guess(rows, setup) };
}

/** Banks put a varying number of lines above the header: finds the one with the columns wanted. */
function headerRowFor(table: Table, mapping: LongMapping | WideMapping): number {
  const wanted =
    mapping.shape === "wide"
      ? [mapping.month]
      : Object.values(mapping.fields).flatMap((source) => ("column" in source ? [source.column] : []));
  const fits = (_row: Table[number], index: number) => {
    const here = new Set(headerOf(table, { ...mapping, headerRow: index + 1 }).map(({ name }) => nameKey(name)));
    return wanted.every((name) => here.has(nameKey(name)));
  };
  const found = table.slice(0, 100).findIndex(fits);
  return found < 0 ? mapping.headerRow : found + 1;
}

/** Continues an import with this file, read as the ones before it; or starts a new one. */
export function withSource(draft: Draft, source: Source | null, setup: Setup): Draft {
  if (!source) return { ...draft, source, mapping: guess(draft.table, setup) };
  const { mapping } = source;
  // A block goes by its labels, wherever they are.
  if (mapping.shape === "block") return { ...draft, source, mapping };
  return { ...draft, source, mapping: { ...mapping, headerRow: headerRowFor(draft.table, mapping) } };
}

/** True when a continued import now reads its files another way, so rows it wrote before would come in twice. */
export function readsAnew({ source, mapping }: Draft): boolean {
  if (!source) return false;
  const { mapping: before } = source;
  if (before.shape !== "long")
    // A row is its month and its name, so a new column, or a corrected amount, repeats nothing.
    return (
      mapping.shape === "long" ||
      before.notation.dates !== mapping.notation.dates ||
      Object.entries(before.columns).some(([column, about]) => about && about.name !== mapping.columns[column]?.name)
    );
  return mapping.shape !== "long" || reading(before) !== reading(mapping);
}

const reading = ({ notation, flip = false, fields }: LongMapping) =>
  JSON.stringify([notation, flip, Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1))]);

const NOTHING: MappedTable = { rows: [], problems: [], skipped: 0, noColumn: [], newColumns: [] };
let last: { table: Table; mapping: Mapping; mapped: MappedTable } | null = null;

/**
 * The rows a draft makes: what the preview shows is what is sent. Nothing
 * until its columns are chosen. The last answer is kept, because a long file
 * takes a moment and typing a name changes no row.
 */
export function mapDraft({ table, mapping }: Draft, { currencyExponent }: Setup): MappedTable {
  if (unmapped(mapping).length > 0) return NOTHING;
  if (last?.table !== table || last.mapping !== mapping)
    last = { table, mapping, mapped: mapTable(table, mapping, currencyExponent) };
  return last.mapped;
}
