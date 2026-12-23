import type { ChartColours } from "@tansuhq/ui";
import type { ChartSpec, FormSpec, KpiData, KpiSpec, PageSpec, Sort, TableSpec } from "@tansuhq/ui/spec";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import {
  ChartView,
  KpiView,
  type MoreRows,
  PageView,
  RowDialog,
  RowToRemove,
  TableView,
} from "../src/blocks/Blocks.tsx";
import { FormatContext, ScopeContext } from "../src/blocks/context.ts";
import { type BlockView, createDataScope } from "../src/blocks/data.ts";
import { type FormEvents, FormView } from "../src/blocks/Form.tsx";
import type { FormState } from "../src/blocks/form-logic.ts";
import type { Row } from "../src/blocks/table.ts";
import { createI18n } from "../src/i18n.ts";

const spec: KpiSpec = {
  spec: 1,
  type: "kpi",
  title: "ledger:kpi.balance",
  data: { path: "kpi/balance" },
  format: "money",
  good: "up",
  caption: "ledger:kpi.vsLastMonth",
};

async function render(view: BlockView<KpiData>, kpi: KpiSpec = spec) {
  const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
  i18n.addResourceBundle("en", "ledger", {
    kpi: { balance: "Balance", vsLastMonth: "vs last month", none: "No balance yet" },
    missing: "Needs an income plugin",
  });
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <FormatContext
        value={{ numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en", timeZone: "UTC" }}
      >
        <KpiView spec={kpi} view={view} />
      </FormatContext>
    </I18nextProvider>,
  );
}

describe("KpiView", () => {
  it("shows the value in the instance's number locale, the delta coloured by good, and the caption", async () => {
    const html = await render({ state: "ready", data: { value: 1234567, previous: 1000000 } });
    expect(html).toContain("Balance");
    expect(html).toContain("12.345,67 €");
    expect(html).toMatch(/<span class="tabular text-good">\+2345,67\s€<\/span>/); // it-IT groups from five digits
    expect(html).toContain("vs last month");
    const down = await render({ state: "ready", data: { value: 1, previous: 2 } }, { ...spec, good: "up" });
    expect(down).toContain("text-bad");
  });

  it("shows a value alone when there is no previous value or caption", async () => {
    const { caption: _, ...bare } = spec;
    const html = await render({ state: "ready", data: { value: 5 } }, { ...bare, format: "number", decimals: 1 });
    expect(html).toContain(">5,0</p>");
    expect(html).not.toContain("text-good");
  });

  it("has a state for loading, error, unavailable and empty", async () => {
    expect(await render({ state: "loading" })).toContain('aria-busy="true"');
    expect(await render({ state: "error", problem: "x" })).toContain("This could not be loaded.");
    expect(await render({ state: "unavailable", key: "ledger:missing" })).toContain("Needs an income plugin");
    expect(await render({ state: "empty" })).toContain("Nothing to show yet.");
    expect(await render({ state: "empty" }, { ...spec, empty: "ledger:kpi.none" })).toContain("No balance yet");
  });
});

const chart: ChartSpec = {
  spec: 1,
  type: "chart",
  title: "ledger:charts.monthly",
  data: { path: "series/monthly" },
  chart: {
    kind: "line",
    x: { format: "month" },
    y: { format: "money" },
    series: [{ key: "a", label: "ledger:series.a", role: "ink" }],
  },
};

const table: TableSpec = {
  spec: 1,
  type: "table",
  title: "ledger:tables.entries",
  data: { path: "entries" },
  columns: [
    { field: "date", label: "ledger:cols.date", format: "date", sortable: true },
    { field: "merchant", label: "ledger:cols.merchant" },
    { field: "amount", label: "ledger:cols.amount", format: "money", align: "end" },
  ],
};

async function renderTable(
  view: BlockView<Row[]>,
  options: {
    spec?: TableSpec;
    sort?: Sort | null;
    more?: MoreRows;
    onEdit?: (row: Row) => void;
    onRemove?: (row: Row) => void;
  } = {},
) {
  const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
  i18n.addResourceBundle("en", "ledger", {
    tables: { entries: "Entries", none: "No entries yet" },
    cols: { date: "Date", merchant: "Merchant", amount: "Amount" },
  });
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <FormatContext
        value={{ numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en", timeZone: "UTC" }}
      >
        <TableView
          spec={options.spec ?? table}
          view={view}
          sort={options.sort ?? null}
          onSort={() => {}}
          more={options.more}
          onEdit={options.onEdit}
          onRemove={options.onRemove}
        />
      </FormatContext>
    </I18nextProvider>,
  );
}

describe("TableView", () => {
  const rows: Row[] = [
    { id: 1, date: "2026-03-12", merchant: "<b>Corner shop</b>", amount: 1250 },
    { id: "1", date: null, merchant: "Bakery", amount: -300 },
  ];

  it("shows the translated headers and each row's cells, formatted, with user data as text", async () => {
    const html = await renderTable({ state: "ready", data: rows });
    expect(html).toContain("Entries");
    expect(html).toContain("Merchant");
    expect(html).toContain("12/03/2026");
    expect(html).toContain("&lt;b&gt;Corner shop&lt;/b&gt;");
    expect(html).not.toContain("<b>");
    expect(html).toMatch(/<td class="py-1 pe-3 last:pe-0 text-end tabular">12,50\s€<\/td>/);
    expect(html).toContain(">—</td>");
    expect(html.match(/<tr class="border-t-hairline">/g)).toHaveLength(2);
  });

  it("makes sortable headers buttons and marks the sorted one", async () => {
    const html = await renderTable({ state: "ready", data: rows }, { sort: { field: "date", direction: "desc" } });
    expect(html).toMatch(
      /<th scope="col" aria-sort="descending"[^>]*><button type="button"[^>]*>Date<span aria-hidden="true"> ↓<\/span><\/button><\/th>/,
    );
    expect(html).toMatch(/<th scope="col" class="[^"]*">Merchant<\/th>/);
    expect(await renderTable({ state: "ready", data: rows }, { sort: { field: "date", direction: "asc" } })).toContain(
      " ↑",
    );
  });

  it("offers more rows when there are some, disabled while they load, with the error when they failed", async () => {
    const onMore = () => {};
    expect(await renderTable({ state: "ready", data: rows })).not.toContain("Load more");
    const idle = await renderTable({ state: "ready", data: rows }, { more: { loading: false, failed: false, onMore } });
    expect(idle).toMatch(/<button type="button" class="[^"]*">Load more<\/button>/);
    const busy = await renderTable({ state: "ready", data: rows }, { more: { loading: true, failed: false, onMore } });
    expect(busy).toMatch(/<button type="button" disabled="" class="[^"]*">Load more<\/button>/);
    const failed = await renderTable(
      { state: "ready", data: rows },
      { more: { loading: false, failed: true, onMore } },
    );
    expect(failed).toContain("This could not be loaded.");
  });

  it("has the block states, with its own empty message", async () => {
    expect(await renderTable({ state: "loading" })).toContain('aria-busy="true"');
    expect(await renderTable({ state: "empty" })).toContain("Nothing to show yet.");
    expect(await renderTable({ state: "empty" }, { spec: { ...table, empty: "ledger:tables.none" } })).toContain(
      "No entries yet",
    );
  });
});

describe("PageView", () => {
  it("renders each kind of block in its span, loading from the page's scope", async () => {
    const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
    i18n.addResourceBundle("en", "ledger", {
      pages: { overview: "Overview" },
      kpi: { balance: "Balance" },
      tables: { entries: "Entries" },
    });
    const page: PageSpec = {
      spec: 1,
      type: "page",
      title: "ledger:pages.overview",
      blocks: [
        { block: spec, span: { lg: 4 } },
        { block: { ...table, paging: "cursor", sort: { field: "date", direction: "desc" } } },
        { block: form },
        { block: chart },
      ],
    };
    const scope = createDataScope(() => new Promise(() => {}));
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ScopeContext value={scope}>
          <PageView plugin="ledger" spec={page} />
        </ScopeContext>
      </I18nextProvider>,
    );
    expect(html).toContain("Overview");
    expect(html).toContain('class="col-span-12 lg:col-span-4"');
    expect(html).toContain("Balance");
    expect(html).toContain("Entries");
    expect(html.match(/aria-busy="true"/g)).toHaveLength(3);
    expect(html).toMatch(/<form novalidate="" class="[^"]*">/i);
  });
});

const form: FormSpec = {
  spec: 1,
  type: "form",
  title: "ledger:forms.add",
  fields: [
    { name: "date", label: "ledger:fields.date", input: "date", required: true },
    { name: "amount", label: "ledger:fields.amount", input: "money", required: true },
    { name: "rate", label: "ledger:fields.rate", input: "percent", help: "ledger:fields.rateHelp" },
    { name: "note", label: "ledger:fields.note", input: "textarea", maxLength: 200 },
    {
      name: "kind",
      label: "ledger:fields.kind",
      input: "select",
      options: [{ value: "in", label: "ledger:kinds.in" }],
    },
    { name: "shop", label: "ledger:fields.shop", input: "select", options: { path: "shops" } },
    { name: "done", label: "ledger:fields.done", input: "toggle" },
  ],
  submit: { method: "POST", path: "entries", label: "ledger:actions.add" },
};

const noEvents: FormEvents = {
  onChange: () => {},
  onSubmit: () => {},
  onConfirm: () => {},
  onCancel: () => {},
  onReload: () => {},
};

async function renderForm(state: Partial<FormState> = {}, spec: FormSpec = form) {
  const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
  i18n.addResourceBundle("en", "ledger", {
    forms: { add: "Add an entry" },
    fields: {
      date: "Date",
      amount: "Amount",
      rate: "Rate",
      rateHelp: "Of the total",
      note: "Note",
      kind: "Kind",
      shop: "Shop",
      done: "Done",
    },
    kinds: { in: "Income" },
    actions: { add: "Add", remove: "Remove" },
    errors: { big: "Too big for this ledger" },
  });
  const full: FormState = {
    values: { note: "<i>hi</i>", done: true },
    errors: {},
    status: "idle",
    message: null,
    ...state,
  };
  const options = {
    kind: [{ value: "in", label: "ledger:kinds.in", translate: true }],
    shop: [{ value: 3, label: "<b>Corner</b>", translate: false }],
  };
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <FormView spec={spec} state={full} options={options} events={noEvents} />
    </I18nextProvider>,
  );
}

describe("FormView", () => {
  it("labels each input, marks required ones and shows help, choices and values as text", async () => {
    const html = await renderForm();
    expect(html).toContain("Add an entry");
    expect(html).toMatch(/<label for="[^"]+-amount" class="text-sm">Amount \*<\/label>/);
    expect(html).toContain("Rate (%)");
    expect(html).toContain("Of the total");
    expect(html).toMatch(/<input id="[^"]+-date" required="" type="date" class="[^"]*" name="date" value=""\/>/);
    expect(html).toMatch(/<input id="[^"]+-amount" required="" type="text" inputMode="decimal"/);
    expect(html).toMatch(/<textarea [^>]*maxLength="200"[^>]*>&lt;i&gt;hi&lt;\/i&gt;<\/textarea>/);
    expect(html).toContain('<option value="in">Income</option>');
    expect(html).toContain('<option value="3">&lt;b&gt;Corner&lt;/b&gt;</option>');
    expect(html).toMatch(/<input id="[^"]+-done" type="checkbox" [^>]*checked=""/);
    expect(html).toMatch(/<button type="submit" class="[^"]*">Add<\/button>/);
  });

  it("marks the fields the server or the shell refused", async () => {
    const html = await renderForm({ errors: { amount: "ledger:errors.big", date: "validation.required" } });
    expect(html).toMatch(
      /<input id="[^"]+-amount" required="" aria-invalid="true" aria-describedby="[^"]+-amount-error"/,
    );
    expect(html).toMatch(/<p id="[^"]+-amount-error" class="text-sm text-bad">Too big for this ledger<\/p>/);
    expect(html).toContain("Required.");
  });

  it("says saved, failed with the server's message, stale with a reload, and disables the button while sending", async () => {
    expect(await renderForm({ status: "saved" })).toContain('<p role="status" class="text-sm text-good">Saved.</p>');
    expect(await renderForm({ status: "failed", message: "the ledger is closed" })).toContain("the ledger is closed");
    expect(await renderForm({ status: "failed" })).toContain("This could not be saved. Try again.");
    const stale = await renderForm({ status: "stale" });
    expect(stale).toContain("This changed elsewhere");
    expect(stale).toMatch(/<button type="button" class="[^"]*">Reload<\/button>/);
    expect(await renderForm({ status: "sending" })).toMatch(/<button type="submit" disabled=""/);
  });

  it("asks before a delete goes ahead", async () => {
    const remove = { ...form, submit: { method: "DELETE" as const, path: "entries", label: "ledger:actions.remove" } };
    const html = await renderForm({ status: "confirming" }, remove);
    expect(html).toContain("This cannot be undone. Go ahead?");
    expect(html).toMatch(/<button type="button" class="[^"]*">Remove<\/button>/);
    expect(html).toContain(">Cancel</button>");
  });
});

describe("ChartView", () => {
  const colours = {
    roles: {},
    text: "",
    axis: "",
    grid: "",
    tooltip: "",
    areaOpacity: 0.25,
  } as unknown as ChartColours;

  async function renderChart(view: BlockView<{ x: string[]; series: { key: string; values: number[] }[] }>) {
    const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
    i18n.addResourceBundle("en", "ledger", { charts: { monthly: "Monthly spending" } });
    return renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ChartView spec={chart} view={view} colours={colours} />
      </I18nextProvider>,
    );
  }

  it("draws a labelled chart once the data is there, and the block states before", async () => {
    // The chart's code loads on first use: until then, the block holds its place.
    const ready = await renderChart({ state: "ready", data: { x: ["2026-01"], series: [{ key: "a", values: [1] }] } });
    expect(ready).toContain("Monthly spending");
    expect(ready).toContain('<div aria-busy="true" class="h-64 w-full animate-pulse bg-surface-sunken"></div>');
    expect(await renderChart({ state: "loading" })).toContain('aria-busy="true"');
    expect(await renderChart({ state: "empty" })).toContain("Nothing to show yet.");
  });
});

describe("TableView row actions", () => {
  const rows: Row[] = [
    { id: 1, date: "2026-03-12", merchant: "Shop", amount: 1 },
    { id: 2, date: "2026-03-13", merchant: "Bank", amount: 2, sourceUrl: "https://bank.example/tx/2" },
  ];

  it("adds an edit button per row, and a source link for a connector's row", async () => {
    const html = await renderTable({ state: "ready", data: rows }, { onEdit: () => {} });
    expect(html).toContain('<span class="sr-only">Actions</span>');
    expect(html).toMatch(/<button type="button" class="[^"]*">Edit<\/button>/);
    expect(html.match(/>Edit</g)).toHaveLength(1);
    expect(html).toContain('<a href="https://bank.example/tx/2" target="_blank" rel="noopener noreferrer"');
  });

  it("adds a delete button too, never on a connector's row", async () => {
    const html = await renderTable({ state: "ready", data: rows }, { onEdit: () => {}, onRemove: () => {} });
    expect(html.match(/>Edit</g)).toHaveLength(1);
    expect(html.match(/>Delete</g)).toHaveLength(1);
    expect(await renderTable({ state: "ready", data: rows }, { onRemove: () => {} })).not.toContain(">Edit<");
  });

  it("says what a delete takes away", async () => {
    const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <FormatContext
          value={{ numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en", timeZone: "UTC" }}
        >
          <RowToRemove spec={table} row={rows[0] as Row} />
        </FormatContext>
      </I18nextProvider>,
    );
    expect(html).toMatch(/<p>cols\.date: 12\/03\/2026 · .*: Shop · .*: 0,01\s€<\/p>/);
    expect(html).toContain("This cannot be undone.");
  });

  it("has no actions column when no row has an action", async () => {
    expect(await renderTable({ state: "ready", data: [rows[0] as Row] })).not.toContain("Actions");
  });
});

describe("RowDialog", () => {
  it("is a labelled modal with a way out", async () => {
    const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
    i18n.addResourceBundle("en", "ledger", { forms: { edit: "Edit the entry" } });
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <RowDialog title="ledger:forms.edit" onClose={() => {}}>
          <p>form</p>
        </RowDialog>
      </I18nextProvider>,
    );
    expect(html).toMatch(/^<div role="dialog" aria-modal="true" aria-label="Edit the entry"/);
    expect(html).toContain(">Cancel</button>");
    expect(html).toContain("<p>form</p>");
  });
});
