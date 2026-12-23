import { nameKey } from "../rows.ts";
import { type DatasetId, datasetOf } from "./datasets.ts";
import { columnsOf, type FieldSource } from "./mapping.ts";
import { type Cell, isBlank, type Notation, readDate, readMoney } from "./values.ts";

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
  costBasis: ["cost basis", "invested", "cost", "versato", "investito", "costo"],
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

/** The notation that reads the most cells of the mapped columns; `usual` when several do. */
export function guessNotation(
  table: Table,
  headerRow: number,
  dataset: DatasetId,
  fields: Readonly<Record<string, FieldSource>>,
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
  const best = <T>(choices: readonly [T, T], cells: readonly Cell[], reads: (cell: Cell, choice: T) => unknown): T => {
    const [first, second] = choices.map((choice) => cells.filter((cell) => reads(cell, choice) !== undefined).length);
    return (second as number) > (first as number) ? choices[1] : choices[0];
  };
  return {
    decimal: best(usual.decimal === "," ? [",", "."] : [".", ","], cellsOf(["money", "number"]), (cell, decimal) =>
      readMoney(cell, { ...usual, decimal }, 2),
    ),
    dates: best(usual.dates === "dmy" ? ["dmy", "mdy"] : ["mdy", "dmy"], cellsOf(["date", "month"]), (cell, dates) =>
      readDate(cell, { dates }),
    ),
  };
}
