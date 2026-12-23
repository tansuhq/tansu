import { CONTRACTS } from "@tansuhq/contracts";
import { describe, expect, it } from "vitest";
import {
  columnsOf,
  DATASETS,
  type LongMapping,
  type Mapping,
  MappingSchema,
  mapTable,
  parseCsv,
} from "../../src/tabular/index.ts";

const notation = { decimal: ",", dates: "dmy" } as const;
const expenses: LongMapping = {
  shape: "long",
  dataset: "expenses",
  headerRow: 1,
  notation,
  fields: {
    date: { column: "Data" },
    amount: { column: "Importo" },
    category: { column: "Categoria" },
    merchant: { column: "Negozio" },
  },
};
const read = (text: string, mapping: Mapping = expenses, exponent = 2) =>
  mapTable(parseCsv(text.trim().replace(/^ +/gm, "")).rows, mapping, exponent);
const values = (text: string, mapping?: Mapping, exponent?: number) =>
  read(text, mapping, exponent).rows.map((row) => row.values);

const FILE = `
  Data;Negozio;Categoria;Importo
  01/02/2030;Bottega;Spesa;12,50
  feb 2030;;Affitto;700
  02/02/2030;Bar;Svago;3,00
  02/02/2030;Bar;Svago;3,00`;

it("every dataset's contract is an ingestion contract, and its value and identity are fields", () => {
  for (const { contract, fields, value, ...more } of Object.values(DATASETS)) {
    expect(CONTRACTS.get(contract)?.kind).toBe("ingestion");
    expect(Object.keys(fields)).toEqual(expect.arrayContaining([value, ...("identity" in more ? more.identity : [])]));
  }
});

describe("mapTable", () => {
  it("reads a long table, days and whole months alike", () => {
    const { rows, problems, skipped } = read(FILE);
    expect(rows.map(({ line, values }) => ({ line, ...values }))).toEqual([
      { line: 2, date: "2030-02-01", precision: "day", amount: 1250, category: "Spesa", merchant: "Bottega" },
      { line: 3, date: "2030-02-01", precision: "month", amount: 70000, category: "Affitto" },
      { line: 4, date: "2030-02-02", precision: "day", amount: 300, category: "Svago", merchant: "Bar" },
      { line: 5, date: "2030-02-02", precision: "day", amount: 300, category: "Svago", merchant: "Bar" },
    ]);
    expect({ problems, skipped }).toEqual({ problems: [], skipped: 0 });
  });

  it("names rows by what they say: the same after a column is inserted or a line is added", () => {
    const ids = read(FILE).rows.map(({ externalId }) => externalId);
    expect(new Set(ids).size).toBe(4);
    expect(ids[3]).toBe(`${ids[2]}-2`);
    const moved = `
      Importo;Note;Data;Categoria;Negozio
      9;x;1/1/2030;Altro;
      12,50;x;2030-02-01;Spesa;Bottega`;
    expect(read(moved).rows[1]?.externalId).toBe(ids[0]);
  });

  it("finds a header whatever its case and spaces, below a file's title lines", () => {
    const text = `
      Estratto conto;;
      ;;
      DATA ;  importo;Categoria;negozio
      01/02/2030;1;Spesa;`;
    expect(read(text, { ...expenses, headerRow: 3 }).rows).toHaveLength(1);
  });

  it("reads nothing when a column is gone, and says which", () => {
    const renamed = read(FILE.replace("Importo", "Euro").replace("Negozio", "Dove"));
    expect(renamed).toEqual({ rows: [], problems: [], skipped: 0, newColumns: [], noColumn: ["Importo", "Negozio"] });
    expect(mapTable([], expenses, 2).noColumn).toHaveLength(4);
  });

  it("reports a bad cell with its line, and goes on", () => {
    const text = `
      Data;Negozio;Categoria;Importo
      31/02/2030;Bar;Svago;1
      01/02/2030;Bar;;tre
      ;;;
      01/02/2030;Bar;Svago;
      01/02/2030;Bar;${"x".repeat(101)};1
      01/02/2030;Bar;Svago;1`;
    const { rows, problems, skipped } = read(text);
    expect(rows.map(({ line }) => line)).toEqual([7]);
    expect(skipped).toBe(1);
    expect(problems).toEqual([
      { line: 2, field: "date", problem: "unreadable", text: "31/02/2030" },
      { line: 3, field: "amount", problem: "unreadable", text: "tre", month: "2030-02" },
      { line: 3, field: "category", problem: "missing", text: "", month: "2030-02" },
      { line: 6, field: "category", problem: "refused", text: "x".repeat(80), month: "2030-02" },
    ]);
  });

  it("takes a bank's signs: spending below zero, what came in left out", () => {
    const text = `
      Data;Importo
      01/02/2030;-12,50
      02/02/2030;1.500,00
      03/02/2030;0`;
    const fields = { date: { column: "Data" }, amount: { column: "Importo" }, category: { value: "Da smistare" } };
    const bank: Mapping = { ...expenses, fields, flip: true, onlyPositive: true };
    expect(values(text, bank)).toEqual([
      { date: "2030-02-01", precision: "day", amount: 1250, category: "Da smistare" },
    ]);
    expect(read(text, bank).skipped).toBe(2);
    expect(values(text, { ...bank, onlyPositive: false }).map(({ amount }) => amount)).toEqual([1250, -150000, 0]);
  });

  it("reads balances by month, and names them by account and month", () => {
    const balances: Mapping = {
      ...expenses,
      dataset: "balances",
      fields: {
        month: { column: "Mese" },
        account: { column: "Conto" },
        class: { column: "Tipo", words: { Liquidità: "cash", " fondo ": "pension" } },
        balance: { column: "Saldo" },
      },
    };
    const table = (balance: string) => `
      Mese;Conto;Tipo;Saldo
      gen 2030;Corrente;LIQUIDITÀ;${balance}
      gen 2030;Previdenza;Fondo;2000
      gen 2030;Casa;property;3000
      gen 2030;Barca;boh;4000`;
    const [before, after] = [read(table("1000"), balances), read(table("1500"), balances)];
    expect(before.rows.map((row) => row.values)).toEqual([
      { month: "2030-01", account: "Corrente", class: "cash", balance: 100000 },
      { month: "2030-01", account: "Previdenza", class: "pension", balance: 200000 },
      { month: "2030-01", account: "Casa", class: "property", balance: 300000 },
    ]);
    expect(before.problems).toEqual([
      { line: 5, field: "class", problem: "unknown_word", text: "boh", month: "2030-01" },
    ]);
    expect(after.rows[0]?.externalId).toBe(before.rows[0]?.externalId);
    expect(read(table("-1"), balances).problems[0]).toMatchObject({ field: "balance", problem: "refused", text: "-1" });
  });

  it("reads trades by price and signed units, or by value and kind", () => {
    const trades = (fields: LongMapping["fields"]): Mapping => ({ ...expenses, dataset: "investments", fields });
    const column = (name: string) => ({ column: name });
    const signed = trades({
      ...{ date: column("Data"), symbol: column("Titolo"), quantity: column("Quote"), price: column("Prezzo") },
      ...{ fees: column("Spese"), exchange: { value: "XETR" } },
    });
    const text = `
      Data;Titolo;Quote;Prezzo;Spese
      01/02/2030;abc;10;12,345;1,50
      01/03/2030;abc;-2,5;20;`;
    const instrument = { symbol: "abc", exchange: "XETR" };
    expect(values(text, signed)).toEqual([
      { date: "2030-02-01", instrument, kind: "buy", quantity: 10, amount: 12345, fees: 150 },
      { date: "2030-03-01", instrument, kind: "sell", quantity: 2.5, amount: 5000 },
    ]);

    const named = trades({
      ...{ date: column("Data"), symbol: column("Titolo"), quantity: column("Quote"), amount: column("Valore") },
      ...{ kind: { column: "Tipo", words: { cedola: "dividend" } }, isin: column("ISIN") },
    });
    const log = `
      Data;Titolo;Quote;Valore;Tipo;ISIN
      01/02/2030;ABC;10;-5,00;cedola;XX0000000001`;
    expect(values(log, named)).toEqual([
      {
        ...{ date: "2030-02-01", kind: "dividend", quantity: 0, amount: 500 },
        instrument: { symbol: "ABC", isin: "XX0000000001" },
      },
    ]);
    expect(read(log.replace("XX0000000001", "?"), named).problems[0]).toMatchObject({ field: "isin", text: "?" });
  });
});

describe("MappingSchema", () => {
  const errors = (mapping: object) =>
    MappingSchema.safeParse(mapping).error?.issues.map(({ path }) => path.join(".")) ?? [];
  const { date, amount, category } = expenses.fields;

  it("takes a whole mapping and refuses what cannot make a row", () => {
    expect(errors(expenses)).toEqual([]);
    expect(errors({ ...expenses, fields: { date, category } })).toEqual(["fields.amount"]);
    expect(errors({ ...expenses, fields: { ...expenses.fields, toString: amount } })).toEqual(["fields.toString"]);
    expect(errors({ ...expenses, fields: { date: { value: "2030-01-01" }, amount, category } })).toEqual([
      "fields.date",
    ]);
    const income = { month: date, source: { value: "Work" }, amount };
    expect(errors({ ...expenses, dataset: "income", fields: { ...income, kind: { value: "work" } } })).toEqual([]);
    expect(errors({ ...expenses, dataset: "income", fields: { ...income, kind: { value: "gift" } } })).toEqual([
      "fields.kind",
    ]);
    expect(errors({ ...expenses, dataset: "investments", fields: { date, symbol: date } })).toEqual(["fields.amount"]);
  });
});

it("columnsOf tells two columns of one name apart and leaves out those without one", () => {
  expect(columnsOf(["Amount", "", " amount\n", null, 2030])).toEqual([
    { name: "Amount", index: 0 },
    { name: "amount (2)", index: 2 },
    { name: "2030", index: 4 },
  ]);
});
