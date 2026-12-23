import { expect, it } from "vitest";
import { guessFields, guessHeaderRow, guessNotation, parseCsv, wordsIn } from "../../src/tabular/index.ts";

const BANK = parseCsv(`Lista movimenti;;;
Conto di prova;;;
;;;
Data operazione;Causale;Importo;Saldo contabile
13/01/2030;Bottega, 2 pezzi;-12,50;100,00
14/01/2030;BOTTEGA, 2 pezzi;-1.200,00;
`).rows;

it("finds the header below a file's title lines", () => {
  expect(guessHeaderRow(BANK)).toBe(4);
  expect(guessHeaderRow([["Date", "Amount"], ["2030-01-01"]])).toBe(1);
  expect(guessHeaderRow([])).toBe(1);
  expect(guessHeaderRow([["", null]])).toBe(1);
});

it("points each field at the column that names it, each column once", () => {
  expect(guessFields("expenses", BANK[3] ?? [])).toEqual({
    date: { column: "Data operazione" },
    amount: { column: "Importo" },
    description: { column: "Causale" },
  });
  // The exact word goes first: `Type` is the class, `Account type` is left for the account.
  expect(guessFields("balances", ["Month", "Account type", "Type", "Value"])).toEqual({
    month: { column: "Month" },
    class: { column: "Type" },
    account: { column: "Account type" },
    balance: { column: "Value" },
  });
  expect(guessFields("income", ["a", "b"])).toEqual({});
});

it("lists a column's words once, whatever their case", () => {
  expect(wordsIn(BANK, 4, "causale")).toEqual(["Bottega, 2 pezzi"]);
  expect(wordsIn(BANK, 4, "Saldo contabile")).toEqual(["100,00"]);
  expect(wordsIn(BANK, 4, "Gone")).toEqual([]);
});

it("takes the notation the cells need, else the usual one", () => {
  const fields = guessFields("expenses", BANK[3] ?? []);
  const american = { decimal: ".", dates: "mdy" } as const;
  expect(guessNotation(BANK, 4, "expenses", fields, american)).toEqual({ decimal: ",", dates: "dmy" });
  const plain = [
    ["Date", "Amount"],
    ["2030-01-01", "3"],
  ];
  const both = guessFields("expenses", plain[0] ?? []);
  expect(guessNotation(plain, 1, "expenses", both, american)).toEqual(american);
  const italian = { decimal: ",", dates: "dmy" } as const;
  expect(guessNotation(plain, 1, "expenses", { category: { value: "x" } }, italian)).toEqual(italian);
});
