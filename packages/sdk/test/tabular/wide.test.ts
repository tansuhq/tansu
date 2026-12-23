import { describe, expect, it } from "vitest";
import {
  guessWide,
  headerOf,
  isWide,
  MappingSchema,
  mapTable,
  parseCsv,
  type WideMapping,
} from "../../src/tabular/index.ts";

const notation = { decimal: ",", dates: "dmy" } as const;
const table = (text: string) => parseCsv(text.trim().replace(/^ +/gm, "")).rows;
const values = (rows: { values: object }[]) => rows.map((row) => row.values);

const SPENDING = table(`
  Mese;Casa;Spesa;Svago;Totale;Note
  gen 2030;700,00;250,10;;950,10;
  feb 2030;-;180;40;220;festa
  mar 2030;;;;;`);
const spending: WideMapping = {
  shape: "wide",
  dataset: "expenses",
  headerRow: 1,
  headerRows: 1,
  notation,
  month: "Mese",
  columns: { Casa: { name: "Casa" }, Spesa: { name: "Spesa" }, Svago: { name: "Svago" }, Totale: null },
};
const BALANCES = table(`
  ;Conto;;Fondo;;Totale
  Mese;Saldo;Note;Saldo;Versato;
  2030-01;100;x;50;40;150
  2030-02;120;;55;;175`);
const balances: WideMapping = {
  shape: "wide",
  dataset: "balances",
  headerRow: 2,
  headerRows: 2,
  notation,
  month: "Mese",
  columns: {
    "Conto: Saldo": { name: "Conto", choice: "cash" },
    "Conto: Note": null,
    "Fondo: Saldo": { name: "Fondo", choice: "pension" },
    "Fondo: Versato": { name: "Fondo", field: "costBasis" },
    Totale: null,
  },
};

describe("a wide table", () => {
  it("gives a row per month and name; an empty cell writes nothing, a dash zero", () => {
    const { rows, problems, skipped, noColumn, newColumns } = mapTable(SPENDING, spending, 2);
    expect(values(rows)).toEqual([
      { date: "2030-01-01", precision: "month", category: "Casa", amount: 70000 },
      { date: "2030-01-01", precision: "month", category: "Spesa", amount: 25010 },
      { date: "2030-02-01", precision: "month", category: "Casa", amount: 0 },
      { date: "2030-02-01", precision: "month", category: "Spesa", amount: 18000 },
      { date: "2030-02-01", precision: "month", category: "Svago", amount: 4000 },
    ]);
    expect({ problems, skipped, noColumn }).toEqual({ problems: [], skipped: 1, noColumn: [] });
    // The total was left out on purpose; nobody said anything about the notes.
    expect(newColumns).toEqual(["Note"]);
  });

  it("names a row by its month and column, so a corrected cell is the same row", () => {
    const corrected = SPENDING.map((row) => row.map((cell) => (cell === "250,10" ? "260,00" : cell)));
    const ids = (rows: typeof SPENDING) => mapTable(rows, spending, 2).rows.map(({ externalId }) => externalId);
    expect(ids(corrected)).toEqual(ids(SPENDING));
    expect(new Set(ids(SPENDING)).size).toBe(5);
  });

  it("reads two header rows, and the columns of one name together", () => {
    expect(headerOf(BALANCES, balances).map(({ name }) => name)).toEqual([
      "Mese",
      "Conto: Saldo",
      "Conto: Note",
      "Fondo: Saldo",
      "Fondo: Versato",
      "Totale",
    ]);
    expect(values(mapTable(BALANCES, balances, 2).rows)).toEqual([
      { month: "2030-01", account: "Conto", class: "cash", balance: 10000 },
      { month: "2030-01", account: "Fondo", class: "pension", balance: 5000, costBasis: 4000 },
      { month: "2030-02", account: "Conto", class: "cash", balance: 12000 },
      { month: "2030-02", account: "Fondo", class: "pension", balance: 5500 },
    ]);
  });

  it("adds up two columns under one name, whichever sign the source uses", () => {
    const rows = table("Month;Market;Shop;Salary\n2030-01;-3;-4;100\n2030-02;;-1;");
    const columns = { Market: { name: "Food" }, Shop: { name: "food " }, Salary: { name: "Salary" } };
    const mapping = { ...spending, month: "Month", columns, flip: true, onlyPositive: true };
    const { rows: read, skipped } = mapTable(rows, mapping, 2);
    expect(read.map(({ values: { category, amount } }) => [category, amount])).toEqual([
      ["Food", 700],
      ["Food", 100],
    ]);
    expect(skipped).toBe(1);
  });

  it("says which cell it could not read, and goes on with the others", () => {
    const rows = table(`
      Mese;Casa;Spesa
      gen 2030;tanto;10
      Totale;5;5
      ;5;5`);
    const { rows: read, problems } = mapTable(rows, { ...spending, columns: { ...spending.columns, Svago: null } }, 2);
    expect(read).toHaveLength(1);
    expect(problems).toEqual([
      { line: 2, field: "amount", problem: "unreadable", text: "tanto", column: "Casa", month: "2030-01" },
      { line: 3, field: "date", problem: "unreadable", text: "Totale", column: "Mese" },
      { line: 4, field: "date", problem: "missing", text: "", column: "Mese" },
    ]);
    const paidIn = table(";Fondo;\nMese;Saldo;Versato\n2030-01;;40");
    const fund = {
      ...balances,
      columns: {
        "Fondo: Saldo": { name: "F", choice: "pension" },
        "Fondo: Versato": { name: "F", field: "costBasis" },
      },
    };
    expect(mapTable(paidIn, fund, 2).problems).toEqual([
      { line: 3, field: "balance", problem: "missing", text: "", column: "Fondo: Saldo", month: "2030-01" },
    ]);
  });

  it("reads nothing when a column it needs is gone", () => {
    const { rows, noColumn } = mapTable(table("Month;Casa\n2030-01;5"), spending, 2);
    expect({ rows, noColumn }).toEqual({ rows: [], noColumn: ["Mese", "Spesa", "Svago"] });
  });
});

describe("a wide mapping", () => {
  const wrong = (mapping: object) =>
    (MappingSchema.safeParse(mapping).error?.issues ?? []).map(({ path, message }) => [path.join("."), message]);

  it("needs a class where the contract does, and a column with the balance", () => {
    expect(wrong(spending)).toEqual([]);
    expect(wrong(balances)).toEqual([]);
    expect(wrong({ ...balances, columns: { A: { name: "A" } } })).toEqual([["columns.A", "class required"]]);
    expect(wrong({ ...balances, columns: { A: { name: "A", choice: "cash", field: "costBasis" } } })).toEqual([
      ["columns.A", "no column has its balance"],
    ]);
    expect(wrong({ ...balances, columns: { A: { name: "A", choice: "gold" } } })).toContainEqual([
      "columns.A",
      "not one of the choices",
    ]);
    expect(wrong({ ...spending, columns: { A: { name: "A", choice: "cash", field: "balance" } } })).toEqual([
      ["columns.A", "not an amount of this dataset"],
      ["columns.A", "not one of the choices"],
      ["columns.A", "no column has its amount"],
    ]);
    expect(wrong({ ...spending, columns: { Totale: null } })).toEqual([["columns", "at least one column"]]);
    expect(wrong({ ...spending, dataset: "investments" })).toHaveLength(1);
    expect([isWide("debts"), isWide("investments")]).toEqual([true, false]);
  });
});

describe("guessWide", () => {
  it("finds the months, and leaves out totals and what holds no numbers", () => {
    expect(guessWide(SPENDING, spending, { decimal: ".", dates: "mdy" })).toEqual({
      month: "Mese",
      notation: { decimal: ",", dates: "mdy" },
      columns: { Casa: { name: "Casa" }, Spesa: { name: "Spesa" }, Svago: { name: "Svago" }, Totale: null, Note: null },
    });
  });

  it("takes the name from the upper row when the lower one says which amount it is", () => {
    expect(guessWide(BALANCES, balances, notation)?.columns).toEqual({
      "Conto: Saldo": { name: "Conto" },
      "Conto: Note": null,
      "Fondo: Saldo": { name: "Fondo" },
      "Fondo: Versato": { name: "Fondo", field: "costBasis" },
      Totale: null,
    });
    const repeated = table(";Anna;Anna;Bruno\nMese;Cibo;Libri;Cibo\n2030-01;1;2;3");
    expect(guessWide(repeated, { ...spending, headerRow: 2, headerRows: 2 }, notation)?.columns).toEqual({
      "Anna: Cibo": { name: "Anna: Cibo" },
      "Anna: Libri": { name: "Libri" },
      "Bruno: Cibo": { name: "Bruno: Cibo" },
    });
  });

  it("knows a sheet's dates, which are numbers, by their header or their order", () => {
    const months = (header: string, days: unknown[]) =>
      guessWide([[header, "Casa"], ...days.map((day) => [day as number, 5])], spending, notation)?.month;
    expect(months("Mese", [47_484, 47_484])).toBe("Mese");
    expect(months("", [47_484, 47_515])).toBeUndefined();
    expect(months("Quando", [47_484, 47_515])).toBe("Quando");
    expect(months("Quando", [47_515, 47_484])).toBeUndefined();
    expect(months("Quando", [1, 2])).toBeUndefined();
  });

  it("finds nothing where no column holds months", () => {
    expect(guessWide(table("A;B\nx;1"), spending, notation)).toBeNull();
  });
});
