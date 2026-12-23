import { DATASET_IDS, DATASETS, type Dataset, type Mapping, mapTable, parseCsv } from "@tansuhq/sdk/tabular";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { withField, withHeader, withWord } from "../src/mapping/draft.ts";
import { MappingEditor, MappingPreview, mappingStrings, startDraft, unmapped } from "../src/mapping-entry.ts";
import { translator } from "../src/page-entry.ts";

const usual = { decimal: ",", dates: "dmy" } as const;
const t = translator("mapping", { mapping: mappingStrings("en") });
const format = { numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en" };
const table = (text: string) => parseCsv(text).rows;

const BANK = table(`Invented Bank
Data;Importo;Categoria;Negozio
03/01/2030;-12,50;Food;Corner shop
04/01/2030;1.000,00;Salary;
05/01/2030;abc;Food;`);
const BALANCES = table(`Month,Account,Type,Balance
2030-01,Everyday,cash,100.00
2030-01,Broker,Shares,200.50`);

describe("a draft", () => {
  it("starts from what the table says, and says what is missing", () => {
    const draft = startDraft(BANK, "expenses", usual);
    expect(draft).toEqual({
      shape: "long",
      dataset: "expenses",
      headerRow: 2,
      notation: usual,
      fields: {
        date: { column: "Data" },
        amount: { column: "Importo" },
        category: { column: "Categoria" },
        merchant: { column: "Negozio" },
      },
    });
    expect(unmapped(draft)).toEqual([]);
    expect(unmapped(withField(withField(draft, "date", null), "category", { value: "" }))).toContain("category");
    expect(unmapped(withField(withField(draft, "date", null), "category", null))).toEqual(["date", "category"]);
    expect(unmapped(withHeader(BANK, "expenses", 1, usual))).toEqual(["date", "amount", "category"]);
    expect(unmapped(startDraft([], "income", usual))).toEqual(["month", "source", "amount"]);
  });

  it("learns a column's words, one at a time", () => {
    const draft = startDraft(BALANCES, "balances", usual);
    const one = withWord(withWord(draft, "class", "Shares", "investments"), "class", "Flat", "property");
    expect(one.fields.class).toEqual({ column: "Type", words: { Shares: "investments", Flat: "property" } });
    expect(withWord(one, "class", "Flat", "").fields.class).toEqual({
      column: "Type",
      words: { Shares: "investments" },
    });
    expect(withWord(withField(draft, "class", { value: "cash" }), "class", "x", "cash").fields.class).toEqual({
      value: "cash",
    });
  });
});

// Without a browser, a change is an element's own handler, found by its label's text.
type Props = { children?: ReactNode; label?: string; onChange?: (value: unknown) => void };
function handlers(node: ReactNode, found = new Map<string, (value: unknown) => void>()) {
  if (Array.isArray(node)) for (const child of node) handlers(child, found);
  if (!isValidElement(node)) return found;
  const { type, props } = node as ReactElement<Props>;
  if (typeof props.label === "string" && props.onChange) found.set(props.label, props.onChange);
  else if (typeof type === "function" && type.name === "FieldEditor")
    handlers((type as (props: Props) => ReactNode)(props), found);
  else handlers(props.children, found);
  return found;
}
const editor = (rows: typeof BANK, mapping: Mapping, onChange: (next: Mapping) => void = () => {}) => {
  const props = { table: rows, mapping, datasets: DATASET_IDS, usual, t, onChange };
  return {
    html: renderToStaticMarkup(<MappingEditor {...props} />),
    change: (label: string, value: unknown) => handlers(MappingEditor(props)).get(label)?.(value),
  };
};

describe("the editor", () => {
  const draft = startDraft(BALANCES, "balances", usual);

  it("asks for each field, and what each word of a kind means", () => {
    const { html } = editor(BALANCES, draft);
    for (const text of ["Month *", "Account *", "Class *", "Balance *", "Paid in", "“Shares” stands for"])
      expect(html).toContain(text);
    expect(html).not.toContain("Still to choose");
    expect(html).not.toContain("Spending is written below zero");
    expect(html).toContain("1: Month · Account · Type · Balance");
    // "cash" is a code already.
    expect(html).toMatch(/“cash” stands for.*?<option value="cash" selected="">Cash/);
  });

  it("answers each question with a new mapping", () => {
    const onChange = vi.fn();
    const { change } = editor(BALANCES, draft, onChange);
    const last = () => onChange.mock.lastCall?.[0] as Mapping;
    change("“Shares” stands for", "investments");
    expect(last().fields.class).toEqual({ column: "Type", words: { Shares: "investments" } });
    change("Account *", " same");
    expect(last().fields.account).toEqual({ value: "Account" });
    change("Class *", " same");
    expect(last().fields.class).toEqual({ value: "cash" });
    change("Class *", "");
    expect(last().fields).not.toHaveProperty("class");
    change("Paid in", "Balance");
    expect(last().fields.costBasis).toEqual({ column: "Balance" });
    change("How it writes numbers", ",");
    expect(last().notation).toEqual({ decimal: ",", dates: "dmy" });
    change("How it writes days", "mdy");
    expect(last().notation.dates).toBe("mdy");
    change("Row with the column names", "2");
    expect(last().headerRow).toBe(2);
    change("What it holds", "income");
    expect(last()).toMatchObject({ dataset: "income", fields: { month: { column: "Month" } } });
  });

  it("offers a bank's file its two switches", () => {
    const onChange = vi.fn();
    const mapping = startDraft(BANK, "expenses", usual);
    const { html, change } = editor(BANK, mapping, onChange);
    expect(html).toContain("Spending is written below zero");
    change("Spending is written below zero, as banks do", true);
    expect(onChange).toHaveBeenLastCalledWith({ ...mapping, flip: true, onlyPositive: true });
    change("Leave out what is not spending, such as money received", true);
    expect(onChange).toHaveBeenLastCalledWith({ ...mapping, onlyPositive: true });
  });

  it("keeps a value that is the same for every row, and a column the table lost", () => {
    const onChange = vi.fn();
    const fixed = withField(withField(draft, "class", { value: "cash" }), "account", { value: "Everyday" });
    const { html, change } = editor(BALANCES, withField(fixed, "balance", { column: "Gone" }), onChange);
    expect(html).toContain('value="Everyday"');
    expect(html).toContain("Gone (not in this table)");
    change("Class, for every row", "pension");
    expect(onChange.mock.lastCall?.[0].fields.class).toEqual({ value: "pension" });
  });

  it("does not take a column of many words for a kind", () => {
    const rows = [
      ["Month", "Source", "Amount", "Kind"],
      ...Array.from({ length: 31 }, (_, i) => ["", "", "", `w${i}`]),
    ];
    const { html } = editor(rows, startDraft(rows, "income", usual));
    expect(html).toContain("This column has 31 different values");
    expect(html).not.toContain("“w1”");
  });
});

describe("the preview", () => {
  const preview = (rows: typeof BANK, mapping: Mapping) =>
    renderToStaticMarkup(
      <MappingPreview {...{ dataset: mapping.dataset, mapped: mapTable(rows, mapping, 2), format, t }} />,
    );

  it("shows the rows as they will be stored, and why the others will not", () => {
    const html = preview(BANK, { ...startDraft(BANK, "expenses", usual), flip: true, onlyPositive: true });
    expect(html).toContain("Rows ready: 1.");
    expect(html).toContain("not spending: 1.");
    expect(html).toMatch(/12,50.*Food.*Corner shop/);
    expect(html).toContain("Row 5: “abc” cannot be read as Amount.");
    expect(html).not.toContain("Description");
  });

  it("shows a trade's instrument, a month and a kind in words", () => {
    const trades = table("Date,Symbol,Quantity,Price\n2030-01,AAA,-2,10.5");
    const html = preview(trades, startDraft(trades, "investments", usual));
    expect(html).toContain("AAA");
    expect(html).toContain("Sale");
    const spent = table("Date,Amount,Category\n2030-01,3,Food");
    expect(preview(spent, startDraft(spent, "expenses", usual))).toMatch(/Jan\w* 2030/);
  });

  it("cuts a long list of problems short, and says which column is gone", () => {
    const rows = table(`Data;Importo;Categoria\n${"x;1;Food\n".repeat(13)}`);
    const mapping = startDraft(rows, "expenses", usual);
    expect(preview(rows, mapping)).toContain("And 3 more.");
    expect(preview([["Other"]], { ...mapping, headerRow: 1 })).toContain("no column named Data, Importo, Categoria");
  });
});

it("has a word for every field and choice of every dataset", () => {
  for (const [id, { fields }] of Object.entries(DATASETS) as [string, Dataset][])
    for (const [name, { choices = [] }] of Object.entries(fields)) {
      const key = `mapping:fields.${id}.${name}`;
      expect(t(key)).not.toBe(key);
      for (const code of choices) expect(t(`mapping:choices.${id}.${code}`)).not.toContain("mapping:");
    }
  expect(mappingStrings("it")).toHaveLength(2);
});
