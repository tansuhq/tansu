import { MonthSchema, roundMinor } from "@tansuhq/contracts";
import { nameKey } from "../rows.ts";
import { findLabel, labelsIn, labelsWithValues } from "./block.ts";
import { type Dataset, datasetOf, type Field, WIDE_DATASETS } from "./datasets.ts";
import {
  type BlockMapping,
  byName,
  type FieldSource,
  headerOf,
  type LongMapping,
  type Mapping,
  type WideMapping,
} from "./mapping.ts";
import { type Cell, isBlank, type Notation, readDate, readMoney, readMonth, readNumber } from "./values.ts";

/** A row of an ingestion contract, with the row of the table it came from, counted from 1. */
export type MappedRow = {
  externalId: string;
  line: number;
  /** The tab it is in, when several are read together. */
  tab?: string;
  values: Record<string, unknown>;
};
/**
 * Why a row was left out: a field with no value (`missing`), one nobody can
 * read (`unreadable`), a word that stands for no choice (`unknown_word`), or
 * a value the contract refuses (`refused`).
 */
export type Problem = {
  line: number;
  tab?: string;
  field: string;
  problem: "missing" | "unreadable" | "unknown_word" | "refused";
  /** What the cell says, cut short. */
  text: string;
  /** In a wide table, the column it is in; in a block, the label. */
  column?: string;
  /** The month of the row, when that much of it could be read. */
  month?: string;
};
export type MappedTable = {
  rows: MappedRow[];
  problems: Problem[];
  /** Rows that say nothing: blank, or without a value. */
  skipped: number;
  /** Columns or labels the mapping names and the table does not have. Nothing is read then. */
  noColumn: string[];
  /** In a wide table or a block, what the mapping says nothing about: new columns, as a rule. They are not read. */
  newColumns: string[];
};

type Values = Record<string, unknown>;

const show = (cell: Cell) => (isBlank(cell) ? "" : String(cell).trim().slice(0, 80));

/** One cell as its field's value: null for no value, or a problem. */
function readField(
  cell: Cell,
  { kind, choices }: Field,
  source: FieldSource,
  notation: Notation,
  exponent: number,
): unknown {
  switch (kind) {
    case "date":
      return readDate(cell, notation);
    case "month":
      return readMonth(cell, notation);
    case "money":
      return readMoney(cell, notation, exponent);
    case "number":
      return readNumber(cell, notation);
    case "text":
      return isBlank(cell) ? null : String(cell).trim();
    case "choice": {
      if (isBlank(cell)) return null;
      const word = nameKey(String(cell));
      const words = "words" in source && source.words ? source.words : {};
      const code = Object.entries(words).find(([known]) => nameKey(known) === word)?.[1] ?? word;
      return choices?.includes(code) ? code : undefined;
    }
  }
}

/** What the source leaves to be worked out: a trade's kind and value, a date's precision. */
function settle(read: Values, { dataset, flip }: LongMapping, field: Dataset, exponent: number): Values {
  const values = { ...read };
  if (typeof values.date === "object") Object.assign(values, values.date);
  const amount = values[field.value];
  if (flip && typeof amount === "number") values[field.value] = -amount || 0;
  if (dataset !== "investments") return values;

  const { symbol, exchange, isin, price, quantity: units, kind: named, precision: _day, ...trade } = values;
  const quantity = typeof units === "number" ? units : 0;
  const worth = trade.amount ?? (typeof price === "number" ? roundMinor(quantity * price * 10 ** exponent) : undefined);
  const kind = named ?? (quantity < 0 ? "sell" : "buy");
  return {
    ...trade,
    kind,
    instrument: { symbol, ...(exchange !== undefined && { exchange }), ...(isin !== undefined && { isin }) },
    // Some write a dividend's units, which the contract does not take.
    quantity: kind === "buy" || kind === "sell" ? Math.abs(quantity) : 0,
    // The kind says which way the money went.
    ...(typeof worth === "number" && { amount: Math.abs(worth) }),
    ...(typeof trade.fees === "number" && { fees: Math.abs(trade.fees) }),
  };
}

/** A short name for a text, the same every time; not a secret, and not made to resist anyone. */
function digest(text: string): string {
  const half = (seed: number) => {
    let [high, low] = [0xdeadbeef ^ seed, 0x41c6ce57 ^ seed];
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      high = Math.imul(high ^ code, 2654435761);
      low = Math.imul(low ^ code, 1597334677);
    }
    high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
    low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
    return (4294967296 * (2097151 & low) + (high >>> 0)).toString(36).padStart(11, "0");
  };
  return half(0) + half(1);
}

/**
 * Names each row by what it says, so a file read again, or one that overlaps
 * another, gives the same rows the same names. The second of two equal rows
 * is `…-2`: both happened.
 */
export function namer({ identity }: Pick<Dataset, "identity">): (values: Values) => string {
  const seen = new Map<string, number>();
  return (values) => {
    const same = identity
      ? identity.map((name) => nameKey(String(values[name])))
      : Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1));
    const id = digest(JSON.stringify(same));
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    return count === 1 ? id : `${id}-${count}`;
  };
}

type Table = readonly (readonly Cell[])[];
const nothing = (): MappedTable => ({ rows: [], problems: [], skipped: 0, noColumn: [], newColumns: [] });

/** A tab of a spreadsheet. */
export type TabTable = { title: string; table: Table };
/** The month a tab is named after, written `YYYY-MM`; null for any other name. */
export const tabMonth = (title: string): string | null => MonthSchema.safeParse(title.trim()).data ?? null;

type Reader = {
  exponent: number;
  /** What a row without a day or a month takes. */
  month: string | null;
  nameOf: ReturnType<typeof namer>;
};

/** Where each column is, by its header's folded text. */
const placesIn = (table: Table, mapping: { headerRow: number; headerRows?: 1 | 2 }) =>
  new Map(headerOf(table, mapping).map(({ name, index }) => [nameKey(name), index]));

/**
 * Applies a mapping to a table. The preview and the import are both this
 * call. A row with a problem is reported and left out; the others go on.
 * `exponent` is the base currency's number of decimals.
 */
export const mapTable = (table: Table, mapping: Mapping, exponent: number): MappedTable =>
  mapTabs([{ title: "", table }], mapping, exponent);

/**
 * Applies one mapping to several tabs, as one table: equal rows in two tabs
 * are two rows. In a tab named as a month, a row without a day takes that
 * month. An empty tab among others says nothing. Rows and problems say their
 * tab when there are several.
 */
export function mapTabs(tabs: readonly TabTable[], mapping: Mapping, exponent: number): MappedTable {
  const several = tabs.length > 1;
  const read = several ? tabs.filter(({ table }) => !table.every((row) => row.every(isBlank))) : tabs;
  const result = nothing();
  if (mapping.shape === "block") {
    // An account opened later has no label in the older tabs: only one that is nowhere is lost.
    const labels = read.map(({ table }) => labelsIn(table));
    result.noColumn = wantedBy(mapping).filter((name) => !labels.some((each) => findLabel(each, name)));
    if (result.noColumn.length > 0) return result;
  }
  const { identity } = datasetOf(mapping.dataset);
  // A wide table's cell is its month's: when its amount changes, it is the same row.
  const same = mapping.shape === "long" ? identity : (identity ?? ["date", WIDE_DATASETS[mapping.dataset].name]);
  const nameOf = namer(same ? { identity: same } : {});
  for (const { title, table } of read) {
    const reader = { exponent, month: tabMonth(title), nameOf };
    const one =
      mapping.shape === "long"
        ? mapLong(table, mapping, reader)
        : mapping.shape === "wide"
          ? mapWide(table, mapping, reader)
          : mapBlock(table, mapping, reader);
    const tab = several ? { tab: title } : {};
    result.rows.push(...one.rows.map((row) => ({ ...row, ...tab })));
    result.problems.push(...one.problems.map((problem) => ({ ...problem, ...tab })));
    result.skipped += one.skipped;
    result.noColumn.push(...one.noColumn.map((name) => (several ? `${title}: ${name}` : name)));
    result.newColumns.push(...one.newColumns.filter((name) => !result.newColumns.includes(name)));
  }
  return result.noColumn.length > 0
    ? { ...nothing(), noColumn: result.noColumn, newColumns: result.newColumns }
    : result;
}

/** The columns or labels a mapping reads, the month's first. */
const wantedBy = (mapping: Pick<BlockMapping, "dataset" | "columns" | "month">) => [
  ...(mapping.month === null ? [] : [mapping.month]),
  ...byName(mapping).flatMap(({ parts }) => parts.map(({ column }) => column)),
];

function mapLong(table: Table, mapping: LongMapping, { exponent, month: tabs, nameOf }: Reader): MappedTable {
  const dataset = datasetOf(mapping.dataset);
  const result = nothing();
  const places = placesIn(table, mapping);
  const sources = Object.entries(mapping.fields);
  for (const [, source] of sources)
    if ("column" in source && !places.has(nameKey(source.column))) result.noColumn.push(source.column);
  if (result.noColumn.length > 0) return result;

  for (const [index, cells] of table.entries()) {
    const line = index + 1;
    if (line <= mapping.headerRow || cells.every(isBlank)) continue;
    const cellOf = (source: FieldSource): Cell =>
      "column" in source
        ? cells[places.get(nameKey(source.column)) as number]
        : "value" in source
          ? source.value
          : null;
    const valued = [mapping.fields[dataset.value], mapping.fields.price, mapping.fields.quantity].filter((s) => !!s);
    if (valued.every((source) => isBlank(cellOf(source)))) {
      result.skipped++;
      continue;
    }

    const read: Values = {};
    const problems: Problem[] = [];
    for (const [name, source] of sources) {
      const field = dataset.fields[name] as Field;
      const cell = cellOf(source);
      const value = readField(cell, field, source, mapping.notation, exponent);
      const problem = (what: Problem["problem"]) =>
        problems.push({ line, field: name, problem: what, text: show(cell) });
      if (value === undefined) problem(field.kind === "choice" ? "unknown_word" : "unreadable");
      else if (value !== null) read[name] = value;
      else if (tabs && field.kind === "date") read[name] = { date: `${tabs}-01`, precision: "month" };
      else if (tabs && field.kind === "month") read[name] = tabs;
      else if (field.required) problem("missing");
    }
    if (problems.length === 0) {
      const values = settle(read, mapping, dataset, exponent);
      if (mapping.onlyPositive && (values[dataset.value] as number) <= 0) {
        result.skipped++;
        continue;
      }
      const checked = dataset.schema.safeParse(values);
      if (checked.success) {
        result.rows.push({ externalId: nameOf(values), line, values });
        continue;
      }
      const path = checked.error.issues[0]?.path.map(String) ?? [];
      const field = path.at(-1) ?? dataset.value;
      const source = mapping.fields[field];
      problems.push({ line, field, problem: "refused", text: source ? show(cellOf(source)) : "" });
    }
    const day = read.date as { date: string } | undefined;
    const month = (read.month as string | undefined) ?? day?.date.slice(0, 7) ?? tabs;
    result.problems.push(...problems.map((problem) => ({ ...problem, ...(month && { month }) })));
  }
  return result;
}

/** The labels as a wide table's header, over one row with their values. */
function mapBlock(table: Table, mapping: BlockMapping, reader: Reader): MappedTable {
  const wanted = wantedBy(mapping);
  const labels = labelsIn(table).filter(({ name }) => wanted.some((each) => nameKey(each) === nameKey(name)));
  const lineOf = (column: string) => findLabel(labels, column)?.line ?? 1;
  const known = new Set([...wanted, ...Object.keys(mapping.columns)].map(nameKey));
  const wide = { ...mapping, shape: "wide", headerRow: 1, headerRows: 1 } as const;
  return {
    ...mapWide([labels.map(({ name }) => name), labels.map(({ value }) => value)], wide, reader, lineOf),
    noColumn: [],
    newColumns: labelsWithValues(table)
      .map(({ name }) => name)
      .filter((name) => !known.has(nameKey(name))),
  };
}

/** One row of the contract per month and name; the columns about one name are read together. */
function mapWide(
  table: Table,
  mapping: Omit<WideMapping, "month"> & Pick<BlockMapping, "month">,
  { exponent, month: tabs, nameOf }: Reader,
  /** For a block, where a label is; a label that is not there is an empty cell. */
  lineOf?: (label: string) => number,
): MappedTable {
  const { dataset: id, notation, flip, onlyPositive } = mapping;
  const { name: nameField, choice: choiceField } = WIDE_DATASETS[id];
  const { value: valueField, schema } = datasetOf(id);
  const result = nothing();
  const places = placesIn(table, mapping);
  const names = byName(mapping);
  if (!lineOf) result.noColumn = wantedBy(mapping).filter((column) => !places.has(nameKey(column)));
  const known = new Set([mapping.month ?? "", ...Object.keys(mapping.columns)].map(nameKey));
  result.newColumns = headerOf(table, mapping)
    .map(({ name }) => name)
    .filter((name) => !known.has(nameKey(name)));
  if (result.noColumn.length > 0) return result;

  for (const [index, cells] of table.entries()) {
    const line = index + 1;
    const cellIn = (column: string) => cells[places.get(nameKey(column)) as number];
    if (line <= mapping.headerRow || cells.every(isBlank)) continue;
    const written = names.filter(({ parts }) => parts.some(({ column }) => !isBlank(cellIn(column))));
    if (written.length === 0) {
      result.skipped++;
      continue;
    }
    const monthCell = mapping.month === null ? null : cellIn(mapping.month);
    const month = readMonth(monthCell, notation) ?? (isBlank(monthCell) ? tabs : undefined);
    if (!month) {
      const problem = month === null ? "missing" : "unreadable";
      const field = id === "expenses" ? "date" : "month";
      const where =
        mapping.month === null
          ? { line: lineOf ? 1 : line }
          : { line: lineOf?.(mapping.month) ?? line, column: mapping.month };
      result.problems.push({ field, problem, text: show(monthCell), ...where, ...(tabs && { month: tabs }) });
      continue;
    }
    for (const { name, choice, parts } of written) {
      const values: Values = {
        ...(id === "expenses" ? { date: `${month}-01`, precision: "month" } : { month }),
        [nameField]: name,
        ...(choiceField && choice !== undefined && { [choiceField]: choice }),
      };
      const problems: Problem[] = [];
      const main = parts.find(({ field }) => field === valueField) as (typeof parts)[number];
      const lineAt = (column: string) => lineOf?.(column) ?? line;
      for (const { column, field } of parts) {
        const cell = cellIn(column);
        const read = readMoney(cell, notation, exponent);
        if (read === undefined)
          problems.push({ line: lineAt(column), field, problem: "unreadable", text: show(cell), column });
        else if (read !== null) {
          const signed = flip && field === valueField ? -read || 0 : read;
          values[field] = ((values[field] as number | undefined) ?? 0) + signed;
        }
      }
      if (problems.length === 0 && values[valueField] === undefined)
        problems.push({
          line: lineAt(main.column),
          field: valueField,
          problem: "missing",
          text: "",
          column: main.column,
        });
      if (problems.length === 0) {
        if (onlyPositive && (values[valueField] as number) <= 0) {
          result.skipped++;
          continue;
        }
        const checked = schema.safeParse(values);
        if (checked.success) {
          result.rows.push({ externalId: nameOf(values), line: lineAt(main.column), values });
          continue;
        }
        const path = String(checked.error.issues[0]?.path.at(-1) ?? valueField);
        const part = parts.find(({ field }) => field === path) ?? main;
        problems.push({
          line: lineAt(part.column),
          field: path,
          problem: "refused",
          text: show(cellIn(part.column)),
          column: part.column,
        });
      }
      result.problems.push(...problems.map((problem) => ({ ...problem, month })));
    }
  }
  return result;
}
