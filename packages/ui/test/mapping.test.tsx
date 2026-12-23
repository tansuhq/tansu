import {
  type BlockMapping,
  DATASET_IDS,
  DATASETS,
  type Dataset,
  type DatasetId,
  type LongMapping,
  type Mapping,
  mapTable,
  parseCsv,
  type WideMapping,
} from "@tansuhq/sdk/tabular";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { remap, withField, withWord } from "../src/mapping/draft.ts";
import { MappingEditor, MappingPreview, mappingStrings, startDraft, unmapped } from "../src/mapping-entry.ts";
import { translator } from "../src/page-entry.ts";

const usual = { decimal: ",", dates: "dmy" } as const;
const t = translator("mapping", { mapping: mappingStrings("en") });
const format = { numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en" };
const table = (text: string) => parseCsv(text).rows;

const longDraft = (rows: ReturnType<typeof table>, dataset: DatasetId) =>
  startDraft(rows, dataset, usual) as LongMapping;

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
    const draft = longDraft(BANK, "expenses");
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
    expect(unmapped(remap(BANK, { shape: "long", dataset: "expenses", headerRow: 1 }, usual))).toEqual([
      "date",
      "amount",
      "category",
    ]);
    expect(unmapped(longDraft([], "income"))).toEqual(["month", "source", "amount"]);
  });

  it("learns a column's words, one at a time", () => {
    const draft = longDraft(BALANCES, "balances");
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
  if (typeof props.label === "string" && props.onChange) {
    if (!found.has(props.label)) found.set(props.label, props.onChange);
  } else if (typeof type === "function" && /^(FieldEditor|WideColumns)$/.test(type.name))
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
  const draft = longDraft(BALANCES, "balances");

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
    const last = () => onChange.mock.lastCall?.[0] as LongMapping;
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
    const mapping = longDraft(BANK, "expenses");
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
    const { html } = editor(rows, longDraft(rows, "income"));
    expect(html).toContain("This column has 31 different values");
    expect(html).not.toContain("“w1”");
  });
});

describe("a table with one row per month", () => {
  const WIDE = table("Household 2030;\n;Everyday;Fund;;Total\nMonth;Balance;Balance;Paid in;\n2030-01;100;50;40;150");
  const draft = startDraft(WIDE, "balances", usual) as WideMapping;

  it("is recognised, with its group row, and lacks only what each account is", () => {
    expect(draft).toMatchObject({ shape: "wide", headerRow: 3, headerRows: 2, month: "Month" });
    expect(draft.columns).toEqual({
      "Everyday: Balance": { name: "Everyday" },
      "Fund: Balance": { name: "Fund" },
      "Fund: Paid in": { name: "Fund", field: "costBasis" },
      Total: null,
    });
    expect(unmapped(draft)).toEqual(["Everyday: Balance", "Fund: Balance"]);
    expect(startDraft(table("Month;Food;Rent\n2030-01;1;2"), "expenses", usual)).toMatchObject({
      shape: "wide",
      headerRows: 1,
      columns: { Food: { name: "Food" }, Rent: { name: "Rent" } },
    });
    expect(
      unmapped(remap(table("A,B\nx,1"), { shape: "wide", dataset: "expenses", headerRow: 1, headerRows: 2 }, usual)),
    ).toContain("month");
  });

  it("asks what each column holds", () => {
    const { html } = editor(WIDE, draft);
    for (const text of ["One row per month, a column per account", "Everyday: Balance", "Class *", "Leave it out"])
      expect(html).toContain(text);
    expect(html).toContain("Still to choose: Everyday: Balance, Fund: Balance.");
    expect(html).not.toContain("Which column fills each field");
    const stored = { ...draft, columns: { ...draft.columns, Old: { name: "Old" } } };
    expect(editor(WIDE, stored).html).toContain("Old (not in this table)");
  });

  it("answers each question with a new mapping", () => {
    const onChange = vi.fn();
    const last = () => onChange.mock.lastCall?.[0] as WideMapping;
    const change = (label: string, value: string, mapping = draft) =>
      editor(WIDE, mapping, onChange).change(label, value);
    change("Fund: Balance", "");
    expect(last().columns["Fund: Balance"]).toBeNull();
    change("Total", "balance");
    expect(last().columns.Total).toEqual({ name: "Total" });
    change("Everyday: Balance", "costBasis");
    expect(last().columns["Everyday: Balance"]).toEqual({ name: "Everyday", field: "costBasis" });
    change("Class *", "cash");
    expect(last().columns["Everyday: Balance"]).toEqual({ name: "Everyday", choice: "cash" });
    change("Column with the month", "Total");
    expect(last()).toMatchObject({ month: "Total" });
    expect(last().columns).not.toHaveProperty("Total");
    change("Rows of column names", "1");
    expect(last()).toMatchObject({ headerRows: 1, columns: { Balance: { name: "Balance" } } });
    change("How it is laid out", "long");
    expect(last().shape).toBe("long");
    change("What it holds", "investments");
    expect(last().shape).toBe("long");
    expect(editor(WIDE, { ...draft, month: "" }).html).toContain("Still to choose: Column with the month");
  });

  it("previews each month and name, and the columns nobody spoke of", () => {
    const { Total: _total, ...columns } = draft.columns;
    const mapping: WideMapping = {
      ...draft,
      columns: {
        ...columns,
        "Everyday: Balance": { name: "Everyday", choice: "cash" },
        "Fund: Balance": null,
        "Fund: Paid in": null,
      },
    };
    const rows = [...WIDE, ["2030-02", "abc", "", "", ""]];
    const html = renderToStaticMarkup(
      <MappingPreview dataset="balances" mapped={mapTable(rows, mapping, 2)} format={format} t={t} />,
    );
    expect(html).toContain("nothing is said about them: Total.");
    expect(html).toContain("Row 5: “abc” cannot be read as Everyday: Balance.");
  });
});

describe("a block of labels", () => {
  const BLOCK = table("Household;\nMonth;Jan 2030\nEveryday;100,50\nBroker;1.000,00\nTotal;1.100,50");
  const draft = startDraft(BLOCK, "balances", usual) as BlockMapping;

  it("is recognised by its month, its own or its tab's", () => {
    const columns = { Everyday: { name: "Everyday" }, Broker: { name: "Broker" }, Total: null };
    expect(draft).toEqual({ shape: "block", dataset: "balances", notation: usual, month: "Month", columns });
    expect(unmapped(draft)).toEqual(["Everyday", "Broker"]);
    const bare = BLOCK.slice(2);
    expect(startDraft(bare, "balances", usual).shape).toBe("long");
    expect(startDraft(bare, "balances", usual, true)).toMatchObject({ shape: "block", month: null });
  });

  it("asks what each label holds, and which month it is", () => {
    const onChange = vi.fn();
    const last = () => onChange.mock.lastCall?.[0] as BlockMapping;
    const { html, change } = editor(BLOCK, { ...draft, month: null }, onChange);
    expect(html).toContain("What each label holds");
    expect(html).toContain("The month the tab is named after");
    expect(html).not.toContain("Row with the column names");
    expect(html).not.toContain("Rows of column names");
    change("Class *", "cash");
    expect(last().columns.Month).toBeUndefined();
    change("Label with the month", "Month");
    expect(last().month).toBe("Month");
    change("Label with the month", " tab");
    expect(last().month).toBeNull();
    change("How it is laid out", "wide");
    expect(last()).toMatchObject({ shape: "wide", headerRow: 2 });
    expect(editor(BLOCK, { ...draft, month: "" }).html).toContain("Still to choose: Label with the month");
  });
});

describe("a tab named as a month", () => {
  it("offers its month where a day or a month is asked for", () => {
    const rows = table("Amount;Category\n1;Food");
    const mapping = startDraft(rows, "expenses", usual, true) as LongMapping;
    expect(mapping.fields.date).toEqual({ tab: "month" });
    expect(unmapped(mapping)).toEqual([]);
    const onChange = vi.fn();
    const { html, change } = editor(rows, mapping, onChange);
    expect(html).toContain('<option value=" tab" selected="">The month the tab is named after');
    change("Date *", " tab");
    expect(onChange.mock.lastCall?.[0].fields.date).toEqual({ tab: "month" });
    expect(editor(rows, withField(mapping, "date", null)).html).not.toContain("named after");
  });
});

describe("the preview", () => {
  const preview = (rows: typeof BANK, mapping: Mapping) =>
    renderToStaticMarkup(
      <MappingPreview {...{ dataset: mapping.dataset, mapped: mapTable(rows, mapping, 2), format, t }} />,
    );

  it("shows the rows as they will be stored, and why the others will not", () => {
    const html = preview(BANK, { ...longDraft(BANK, "expenses"), flip: true, onlyPositive: true });
    expect(html).toContain("Rows ready: 1.");
    expect(html).toContain("not spending: 1.");
    expect(html).toMatch(/12,50.*Food.*Corner shop/);
    expect(html).toContain("Row 5: “abc” cannot be read as Amount.");
    expect(html).not.toContain("Description");
  });

  it("shows a trade's instrument, a month and a kind in words", () => {
    const trades = table("Date,Symbol,Quantity,Price\n2030-01,AAA,-2,10.5");
    const html = preview(trades, longDraft(trades, "investments"));
    expect(html).toContain("AAA");
    expect(html).toContain("Sale");
    const spent = table("Date,Amount,Category\n2030-01,3,Food");
    expect(preview(spent, longDraft(spent, "expenses"))).toMatch(/Jan\w* 2030/);
  });

  it("cuts a long list of problems short, and says which column is gone", () => {
    const rows = table(`Data;Importo;Categoria\n${"x;1;Food\n".repeat(13)}`);
    const mapping = longDraft(rows, "expenses");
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
