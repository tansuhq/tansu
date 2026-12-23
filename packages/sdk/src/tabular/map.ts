import { roundMinor } from "@tansuhq/contracts";
import { nameKey } from "../rows.ts";
import { type Dataset, datasetOf, type Field } from "./datasets.ts";
import { columnsOf, type FieldSource, type Mapping } from "./mapping.ts";
import { type Cell, isBlank, type Notation, readDate, readMoney, readMonth, readNumber } from "./values.ts";

/** A row of an ingestion contract, with the row of the table it came from, counted from 1. */
export type MappedRow = { externalId: string; line: number; values: Record<string, unknown> };
/**
 * Why a row was left out: a field with no value (`missing`), one nobody can
 * read (`unreadable`), a word that stands for no choice (`unknown_word`), or
 * a value the contract refuses (`refused`).
 */
export type Problem = {
  line: number;
  field: string;
  problem: "missing" | "unreadable" | "unknown_word" | "refused";
  /** What the cell says, cut short. */
  text: string;
};
export type MappedTable = {
  rows: MappedRow[];
  problems: Problem[];
  /** Rows that say nothing: blank, or without a value. */
  skipped: number;
  /** Columns the mapping names and the table does not have. Nothing is read then. */
  noColumn: string[];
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
function settle(read: Values, { dataset, flip }: Mapping, field: Dataset, exponent: number): Values {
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

/**
 * Applies a mapping to a table. The preview and the import are both this
 * call. A row with a problem is reported and left out; the others go on.
 * `exponent` is the base currency's number of decimals.
 */
export function mapTable(table: readonly (readonly Cell[])[], mapping: Mapping, exponent: number): MappedTable {
  const dataset = datasetOf(mapping.dataset);
  const result: MappedTable = { rows: [], problems: [], skipped: 0, noColumn: [] };
  const places = new Map(
    columnsOf(table[mapping.headerRow - 1] ?? []).map(({ name, index }) => [nameKey(name), index]),
  );
  const sources = Object.entries(mapping.fields);
  for (const [, source] of sources)
    if ("column" in source && !places.has(nameKey(source.column))) result.noColumn.push(source.column);
  if (result.noColumn.length > 0) return result;

  const nameOf = namer(dataset);
  for (const [index, cells] of table.entries()) {
    const line = index + 1;
    if (line <= mapping.headerRow || cells.every(isBlank)) continue;
    const cellOf = (source: FieldSource): Cell =>
      "column" in source ? cells[places.get(nameKey(source.column)) as number] : source.value;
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
    result.problems.push(...problems);
  }
  return result;
}
