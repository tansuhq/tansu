import type { KpiData, KpiSpec, PageSpec, Sort, TableSpec } from "@tansuhq/ui/spec";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { KpiView, type MoreRows, PageView, TableView } from "../src/blocks/Blocks.tsx";
import { FormatContext, ScopeContext } from "../src/blocks/context.ts";
import { type BlockView, createDataScope } from "../src/blocks/data.ts";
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
      <FormatContext value={{ numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en" }}>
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
  options: { spec?: TableSpec; sort?: Sort | null; more?: MoreRows } = {},
) {
  const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
  i18n.addResourceBundle("en", "ledger", {
    tables: { entries: "Entries", none: "No entries yet" },
    cols: { date: "Date", merchant: "Merchant", amount: "Amount" },
  });
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <FormatContext value={{ numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en" }}>
        <TableView
          spec={options.spec ?? table}
          view={view}
          sort={options.sort ?? null}
          onSort={() => {}}
          more={options.more}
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
    expect(html.match(/aria-busy="true"/g)).toHaveLength(2);
  });
});
