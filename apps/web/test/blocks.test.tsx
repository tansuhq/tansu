import type { KpiData, KpiSpec } from "@tansuhq/ui/spec";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { KpiView } from "../src/blocks/Blocks.tsx";
import { FormatContext } from "../src/blocks/context.ts";
import type { BlockView } from "../src/blocks/data.ts";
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
