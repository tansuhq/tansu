import { nameKey } from "@tansuhq/sdk";
import {
  columnsOf,
  decodeText,
  type MappedTable,
  type Mapping,
  mapTable,
  notationOf,
  parseCsv,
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
function headerRowFor(table: Table, { fields, headerRow }: Mapping): number {
  const wanted = Object.values(fields).flatMap((source) => ("column" in source ? [nameKey(source.column)] : []));
  const fits = (row: Table[number]) => {
    const here = new Set(columnsOf(row).map(({ name }) => nameKey(name)));
    return wanted.every((name) => here.has(name));
  };
  const found = table.slice(0, 100).findIndex(fits);
  return found < 0 ? headerRow : found + 1;
}

/** Continues an import with this file, read as the ones before it; or starts a new one. */
export function withSource(draft: Draft, source: Source | null, setup: Setup): Draft {
  if (!source) return { ...draft, source, mapping: guess(draft.table, setup) };
  const headerRow = headerRowFor(draft.table, source.mapping);
  return { ...draft, source, mapping: { ...source.mapping, headerRow } };
}

/** True when a continued import now reads its files another way, so rows it wrote before would come in twice. */
export function readsAnew({ source, mapping }: Draft): boolean {
  if (!source) return false;
  const reading = ({ headerRow: _row, fields, flip = false, onlyPositive: _only, ...rest }: Mapping) =>
    JSON.stringify([rest.notation, flip, Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1))]);
  return reading(source.mapping) !== reading(mapping);
}

const NOTHING: MappedTable = { rows: [], problems: [], skipped: 0, noColumn: [] };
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
