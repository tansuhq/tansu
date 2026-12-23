import { describe, expect, it } from "vitest";
import {
  type BlockMapping,
  type Cell,
  guessBlock,
  labelsWithValues,
  type Mapping,
  MappingSchema,
  mapTable,
  mapTabs,
  tabMonth,
} from "../../src/tabular/index.ts";

const notation = { decimal: ",", dates: "dmy" } as const;
const said = (rows: { values: object }[]) => rows.map(({ values }) => Object.values(values).join(" "));

describe("a tab named as a month", () => {
  it("is one written YYYY-MM, with a month that exists", () => {
    expect(["2030-01", " 2030-12 ", "2030-13", "2030-1", "Gennaio 2030", "2030-01 (2)", ""].map(tabMonth)).toEqual([
      "2030-01",
      "2030-12",
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  const spending: Mapping = {
    shape: "long",
    dataset: "expenses",
    headerRow: 1,
    notation,
    fields: { date: { column: "Data" }, amount: { column: "Importo" }, category: { column: "Categoria" } },
  };
  const header = ["Data", "Importo", "Categoria"];
  const tabs = (tables: Record<string, Cell[][]>) =>
    Object.entries(tables).map(([title, table]) => ({ title, table: [header, ...table] }));

  it("gives its month to a row without a day, and leaves the other days as they are", () => {
    const { rows, problems } = mapTabs(
      tabs({
        "2030-01": [
          ["", "10", "Food"],
          ["31/12/2029", "5", "Food"],
        ],
        "2030-02": [["", "x", "Food"]],
        "2030-13": [["", "10", "Food"]],
      }),
      spending,
      2,
    );
    expect(rows.map(({ tab, line, values }) => [tab, line, values])).toEqual([
      ["2030-01", 2, { date: "2030-01-01", precision: "month", amount: 1000, category: "Food" }],
      ["2030-01", 3, { date: "2029-12-31", precision: "day", amount: 500, category: "Food" }],
    ]);
    expect(problems).toEqual([
      { tab: "2030-02", line: 2, field: "amount", problem: "unreadable", text: "x", month: "2030-02" },
      { tab: "2030-13", line: 2, field: "date", problem: "missing", text: "" },
    ]);
  });

  it("needs no column for the day at all", () => {
    const { date: _date, ...fields } = spending.fields;
    const mapping = MappingSchema.parse({ ...spending, fields: { ...fields, date: { tab: "month" } } });
    expect(said(mapTabs(tabs({ "2030-01": [["", "10", "Food"]] }), mapping, 2).rows)).toEqual([
      "1000 Food 2030-01-01 month",
    ]);
    expect(mapTable([header, ["", "10", "Food"]], mapping, 2).problems).toMatchObject([{ problem: "missing" }]);
    expect(MappingSchema.safeParse({ ...spending, fields: { ...fields, amount: { tab: "month" } } }).success).toBe(
      false,
    );
    const income: Mapping = {
      ...spending,
      dataset: "income",
      fields: { month: { tab: "month" }, source: { column: "Categoria" }, amount: { column: "Importo" } },
    };
    expect(said(mapTabs(tabs({ "2030-01": [["", "10", "Job"]] }), income, 2).rows)).toEqual(["2030-01 Job 1000"]);
  });

  it("names equal rows of two tabs apart, the same way every time", () => {
    const twice = tabs({ "2030-01": [["03/01/2030", "1", "Food"]], "2030-02": [["03/01/2030", "1", "Food"]] });
    const ids = () => mapTabs(twice, spending, 2).rows.map(({ externalId }) => externalId);
    expect(new Set(ids()).size).toBe(2);
    expect(ids()).toEqual(ids());
  });

  it("may be empty, but not without a column the mapping reads", () => {
    const good = tabs({ "2030-01": [["", "1", "Food"]] });
    expect(mapTabs([...good, { title: "2030-02", table: [[""], []] }], spending, 2)).toMatchObject({
      rows: [{}],
      noColumn: [],
    });
    expect(mapTabs([...good, { title: "2030-02", table: [["Data", "Euro", "Categoria"]] }], spending, 2)).toMatchObject(
      { rows: [], noColumn: ["2030-02: Importo"] },
    );
  });

  it("gives its month to a wide row too", () => {
    const wide: Mapping = {
      shape: "wide",
      dataset: "expenses",
      headerRow: 1,
      headerRows: 1,
      notation,
      month: "Mese",
      columns: { Casa: { name: "Casa" } },
    };
    const table = [
      ["Mese", "Casa", "Svago"],
      ["", 3, 1],
    ];
    const two = [
      { title: "2030-01", table },
      { title: "2030-02", table },
    ];
    expect(mapTabs(two, wide, 2)).toMatchObject({ newColumns: ["Svago"], problems: [] });
    expect(said(mapTabs(two, wide, 2).rows)).toEqual(["2030-01-01 month Casa 300", "2030-02-01 month Casa 300"]);
  });
});

describe("a block of labels", () => {
  const BLOCK: Cell[][] = [
    ["Household"],
    [],
    ["Mese", "gen 2030"],
    ["Conto:", 100, "Fondo", "", "€ 2.000,50"],
    ["Versato", "1500"],
    ["Totale", 2100.5],
  ];
  const mapping: BlockMapping = {
    shape: "block",
    dataset: "balances",
    notation,
    month: "Mese",
    columns: {
      Conto: { name: "Current", choice: "cash" },
      Fondo: { name: "Fund", choice: "pension" },
      Versato: { name: "Fund", field: "costBasis" },
      Totale: null,
    },
  };
  const values = ["2030-01 Current cash 10000", "2030-01 Fund pension 200050 150000"];

  it("is read by its labels, wherever they are", () => {
    expect(MappingSchema.safeParse(mapping).success).toBe(true);
    const read = mapTable(BLOCK, mapping, 2);
    expect(said(read.rows)).toEqual(values);
    expect(read).toMatchObject({ rows: [{ line: 4 }, { line: 4 }], problems: [], newColumns: [] });
    const moved = [[], [], ...BLOCK.map((row) => ["", "", ...row])];
    expect(said(mapTable(moved, mapping, 2).rows)).toEqual(values);
    expect(mapTable(moved, mapping, 2).rows.map(({ externalId }) => externalId)).toEqual(
      read.rows.map(({ externalId }) => externalId),
    );
  });

  it("reports a value nobody can read, and a label that is gone or new", () => {
    const edit = (row: number, cells: Cell[]) => BLOCK.map((each, i) => (i === row ? cells : each));
    expect(mapTable(edit(4, ["Versato", "", "15O0"]), mapping, 2).problems).toEqual([
      { line: 5, field: "costBasis", problem: "unreadable", text: "15O0", column: "Versato", month: "2030-01" },
    ]);
    expect(mapTable(edit(4, ["Paid", "1500"]), mapping, 2)).toMatchObject({
      rows: [],
      noColumn: ["Versato"],
    });
    expect(mapTable([...BLOCK, ["Auto", 5]], mapping, 2).newColumns).toEqual(["Auto"]);
    expect(mapTable(edit(2, ["Mese", "boh 2030"]), mapping, 2).problems).toMatchObject([
      { line: 3, column: "Mese", problem: "unreadable" },
    ]);
    // An empty value says nothing, and the label beyond it is not one.
    expect(said(mapTable(edit(3, ["Conto", "", "Fondo", 1]), mapping, 2).rows)).toEqual([
      "2030-01 Fund pension 100 150000",
    ]);
    expect(mapTable(edit(3, ["Conto", 1, "Fondo"]), mapping, 2).problems).toMatchObject([
      { line: 4, column: "Fondo", problem: "missing" },
    ]);
  });

  it("takes its tab's month, and a label may be missing from some tabs but not from all", () => {
    const monthly: BlockMapping = { ...mapping, month: null, columns: { ...mapping.columns, Versato: null } };
    const tabs = [
      { title: "2030-01", table: [["Conto", 1]] },
      { title: "2030-02", table: [[], ["Fondo", 2], ["Conto", 3]] },
    ];
    expect(said(mapTabs(tabs, monthly, 2).rows)).toEqual([
      "2030-01 Current cash 100",
      "2030-02 Current cash 300",
      "2030-02 Fund pension 200",
    ]);
    expect(mapTabs(tabs.slice(0, 1), monthly, 2).noColumn).toEqual(["Fondo"]);
    expect(
      mapTable(
        [
          ["Conto", 1],
          ["Fondo", 1],
        ],
        monthly,
        2,
      ).problems,
    ).toEqual([{ line: 1, field: "month", problem: "missing", text: "" }]);
  });

  it("is guessed: the month, the labels with a figure, and no totals", () => {
    expect(guessBlock(BLOCK, notation)).toEqual({
      month: "Mese",
      notation,
      columns: { Conto: { name: "Conto" }, Fondo: { name: "Fondo" }, Versato: { name: "Versato" }, Totale: null },
    });
    expect(
      guessBlock(
        [
          ["Cash", "1,234.56"],
          ["Cash", "5.5"],
          ["Note", "hello"],
        ],
        notation,
      ),
    ).toEqual({
      month: "",
      notation: { decimal: ".", dates: "dmy" },
      columns: { Cash: { name: "Cash" }, "Cash (2)": { name: "Cash (2)" } },
    });
    expect(labelsWithValues([["Rent 2030", "100 EUR", "x"]])).toEqual([
      { name: "Rent 2030", value: "100 EUR", line: 1 },
    ]);
  });
});
