import { nameKey } from "../rows.ts";
import { labelsWithValues } from "./block.ts";
import { type DatasetId, datasetOf, WIDE_DATASETS, type WideDatasetId } from "./datasets.ts";
import {
  type BlockMapping,
  columnsOf,
  type FieldSource,
  headerOf,
  type WideColumn,
  type WideMapping,
} from "./mapping.ts";
import { type Cell, isBlank, type Notation, readDate, readMoney, readMonth } from "./values.ts";

// First guesses for the mapping wizard, from the table itself. The user sees
// them applied in the preview and corrects them: nothing is imported on a
// guess alone.

type Table = readonly (readonly Cell[])[];

/** Rows looked at for a guess. */
const SAMPLE = 200;
/** A header below this row is the user's to find. */
const HEADERS = 30;

/** The first row about as full as the fullest: a bank's title lines are shorter. */
export function guessHeaderRow(table: Table): number {
  const filled = table.slice(0, HEADERS).map((row) => row.filter((cell) => !isBlank(cell)).length);
  const most = Math.max(0, ...filled);
  return Math.max(1, filled.findIndex((count) => count >= Math.max(1, most * 0.75)) + 1);
}

// Words a header may use, the likeliest first, in English and in Italian.
const WORDS: Record<string, readonly string[]> = {
  date: ["date", "data", "day", "giorno"],
  month: ["month", "mese", "date", "data"],
  amount: ["amount", "importo", "value", "valore", "total", "totale", "net", "netto"],
  category: ["category", "categoria"],
  merchant: ["merchant", "payee", "shop", "store", "negozio", "esercente", "beneficiario"],
  description: ["description", "descrizione", "causale", "notes", "note", "memo", "details", "dettagli"],
  source: ["source", "fonte", "origine", "income", "entrata"],
  account: ["account", "conto", "name", "nome"],
  class: ["class", "classe", "type", "tipo"],
  balance: ["balance", "saldo", "value", "valore", "amount", "importo"],
  costBasis: ["cost basis", "paid in", "invested", "cost", "versato", "investito", "costo"],
  symbol: ["symbol", "ticker", "simbolo", "titolo"],
  exchange: ["exchange", "market", "borsa", "mercato"],
  isin: ["isin"],
  kind: ["kind", "type", "operation", "tipo", "operazione"],
  quantity: ["quantity", "units", "shares", "quantità", "quote"],
  price: ["price", "prezzo"],
  fees: ["fees", "fee", "commissions", "commissioni", "spese"],
  liability: ["debt", "loan", "liability", "debito", "prestito", "mutuo", "name", "nome"],
  payment: ["payment", "instalment", "rata", "pagamento"],
  interest: ["interest", "interessi"],
};

/** The columns whose header says what they are, each used once. */
export function guessFields(dataset: DatasetId, header: readonly Cell[]): Record<string, FieldSource> {
  const free = new Map(columnsOf(header).map(({ name }) => [nameKey(name), name]));
  const fields: Record<string, FieldSource> = {};
  // A header that is the word wins over one that contains it, whatever the field.
  const fits = [
    (key: string, word: string) => key === word,
    (key: string, word: string) => key.split(/[^\p{L}\p{N}]+/u).includes(word),
  ];
  for (const fit of fits)
    for (const field of Object.keys(datasetOf(dataset).fields)) {
      if (fields[field]) continue;
      const key = WORDS[field]?.flatMap((word) => [...free.keys()].filter((known) => fit(known, word)))[0];
      if (key === undefined) continue;
      fields[field] = { column: free.get(key) as string };
      free.delete(key);
    }
  return fields;
}

/** What is written in a column, below its header, without repeats. */
export function wordsIn(table: Table, headerRow: number, column: string): string[] {
  const index = columnsOf(table[headerRow - 1] ?? []).find(({ name }) => nameKey(name) === nameKey(column))?.index;
  if (index === undefined) return [];
  const words = new Map<string, string>();
  for (const row of table.slice(headerRow)) {
    const cell = row[index];
    if (isBlank(cell)) continue;
    const word = String(cell).trim();
    if (!words.has(nameKey(word))) words.set(nameKey(word), word);
  }
  return [...words.values()];
}

type Columns = Readonly<Record<string, FieldSource>>;

/** The notation that reads the most cells of the mapped columns; `usual` when several do. */
export function guessNotation(
  table: Table,
  headerRow: number,
  dataset: DatasetId,
  fields: Columns,
  usual: Notation,
): Notation {
  const places = new Map(columnsOf(table[headerRow - 1] ?? []).map(({ name, index }) => [nameKey(name), index]));
  const cellsOf = (kinds: readonly string[]) =>
    Object.entries(fields).flatMap(([name, source]) => {
      const index = "column" in source ? places.get(nameKey(source.column)) : undefined;
      const kind = datasetOf(dataset).fields[name]?.kind;
      if (index === undefined || !kind || !kinds.includes(kind)) return [];
      return table.slice(headerRow, headerRow + SAMPLE).map((row) => row[index]);
    });
  return notationThatReads(cellsOf(["money", "number"]), cellsOf(["date", "month"]), usual);
}

function notationThatReads(numbers: readonly Cell[], days: readonly Cell[], usual: Notation): Notation {
  const best = <T>(choices: readonly [T, T], cells: readonly Cell[], reads: (cell: Cell, choice: T) => unknown): T => {
    const [first, second] = choices.map((choice) => cells.filter((cell) => reads(cell, choice) !== undefined).length);
    return (second as number) > (first as number) ? choices[1] : choices[0];
  };
  return {
    decimal: best(usual.decimal === "," ? [",", "."] : [".", ","], numbers, (cell, decimal) =>
      readMoney(cell, { ...usual, decimal }, 2),
    ),
    dates: best(usual.dates === "dmy" ? ["dmy", "mdy"] : ["mdy", "dmy"], days, (cell, dates) =>
      readDate(cell, { dates }),
    ),
  };
}

/** A day between 1955 and 2119, as a sheet counts them. */
const isDay = (cell: Cell) => Number.isInteger(cell) && (cell as number) > 20_000 && (cell as number) < 80_000;

const TOTALS = /^(sub-?)?(total[ei]?|sum|somma|average|media)\b/i;
/** The amounts of a wide table's name that its lower header may say. */
const AMOUNTS = ["balance", "costBasis", "payment", "interest"];

/**
 * A wide table's columns: the month's, and what each other one is about.
 * Totals and columns without numbers are left out. Null when no column
 * holds months. A kind or a class is the user's to say.
 */
export function guessWide(
  table: Table,
  { dataset, headerRow, headerRows }: Pick<WideMapping, "dataset" | "headerRow" | "headerRows">,
  usual: Notation,
): Pick<WideMapping, "month" | "columns" | "notation"> | null {
  const header = headerOf(table, { headerRow, headerRows });
  const below = table.slice(headerRow, headerRow + SAMPLE);
  const cellsOf = (index: number) => below.map((row) => row[index]).filter((cell) => !isBlank(cell));
  /** How much of a column a reader understands. */
  const share = (cells: readonly Cell[], reads: (cell: Cell) => unknown) =>
    cells.length === 0 ? 0 : cells.filter((cell) => reads(cell) !== undefined).length / cells.length;
  const isMonths = ({ index, text }: (typeof header)[number]) => {
    const cells = cellsOf(index);
    if (share(cells, (cell) => readMonth(cell, usual)) <= 0.5) return false;
    // A sheet gives a date as a number, and any number reads as one: the header or the order has to say so too.
    if (cells.some((cell) => typeof cell === "string")) return true;
    return (
      WORDS.month?.includes(nameKey(text)) ||
      cells.every((cell, i) => isDay(cell) && (i === 0 || (cell as number) > (cells[i - 1] as number)))
    );
  };
  const month = header.find(isMonths);
  if (!month) return null;
  const others = header.filter((column) => column !== month);
  const notation = notationThatReads(
    others.flatMap(({ index }) => cellsOf(index)),
    cellsOf(month.index),
    usual,
  );
  const amounts = WIDE_DATASETS[dataset as WideDatasetId].amounts as readonly string[];
  const fieldIn = (text: string) =>
    AMOUNTS.find((field) => amounts.includes(field) && WORDS[field]?.includes(nameKey(text)));
  const texts = others.map(({ text }) => nameKey(text));
  const about = ({ name, index, text, group }: (typeof others)[number]): WideColumn | null => {
    if (TOTALS.test(text) || TOTALS.test(group) || share(cellsOf(index), (cell) => readMoney(cell, notation, 2)) <= 0.5)
      return null;
    const field = group === "" ? undefined : fieldIn(text);
    if (field) return { name: group, ...(field !== datasetOf(dataset).value && { field }) };
    const alone = texts.filter((other) => other === nameKey(text)).length === 1;
    return { name: text !== "" && alone ? text : name };
  };
  return { month: month.name, notation, columns: Object.fromEntries(others.map((c) => [c.name, about(c)])) };
}

/** A block's labels, each about what it says; `month` is "" when no label has one beside it. */
export function guessBlock(
  table: Table,
  usual: Notation,
): Pick<BlockMapping, "columns" | "notation"> & { month: string } {
  const labels = labelsWithValues(table);
  const month = labels.find(
    ({ name, value }) =>
      readMonth(value, usual) &&
      // A figure alone reads as a date too: the label has to say it is one.
      (WORDS.month?.includes(nameKey(name)) || (typeof value === "string" && readMoney(value, usual, 2) === undefined)),
  );
  const others = labels.filter((label) => label !== month);
  const notation = notationThatReads(
    others.map(({ value }) => value),
    month ? [month.value] : [],
    usual,
  );
  const about = ({ name, value }: (typeof labels)[number]) =>
    TOTALS.test(name) || readMoney(value, notation, 2) === undefined ? null : { name };
  return {
    month: month?.name ?? "",
    notation,
    columns: Object.fromEntries(others.map((label) => [label.name, about(label)])),
  };
}
