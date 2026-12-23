import { VERSION } from "@tansuhq/ui";
import type { KpiSpec, PageSpec } from "@tansuhq/ui/spec";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { type Catalog, EMPTY_CATALOG } from "../src/catalog.ts";
import { createI18n, type Language } from "../src/i18n.ts";
import { parseRoute } from "../src/routes.ts";
import { Shell, titleKey } from "../src/Shell.tsx";

const kpi: KpiSpec = { spec: 1, type: "kpi", title: "goals:kpi.saved", data: { path: "kpi/saved" }, format: "money" };
const page = (title: string): PageSpec => ({ spec: 1, type: "page", title, blocks: [{ block: kpi, span: { md: 6 } }] });

const catalog: Catalog = {
  instance: { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "en-US", timeZone: "Europe/Rome" },
  pages: [
    { plugin: "goals", id: "goals", title: "goals:pages.goals", kind: "spec", spec: page("goals:pages.goals") },
    { plugin: "budget", id: "month", title: "budget:pages.month", kind: "spec", spec: page("budget:pages.month") },
    {
      plugin: "budget",
      id: "year",
      title: "budget:pages.year",
      kind: "module",
      url: "/plugins/budget/2.0.0/dist/year.js",
      sdk: "^9.0.0",
    },
  ],
  widgets: [],
  settings: [{ plugin: "goals", title: "goals:name" }],
  nav: [
    { plugin: "goals", page: "goals", title: "goals:pages.goals", icon: "target", weight: 60 },
    { plugin: "budget", page: "month", title: "budget:pages.month", icon: "wallet", weight: 10, group: "budget:nav" },
    { plugin: "budget", page: "year", title: "budget:pages.year", icon: "chart-line", weight: 20, group: "budget:nav" },
  ],
};

async function render(
  pathname: string,
  { failed = false, language = "en" as Language, widgets = catalog.widgets } = {},
) {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  i18n.addResourceBundle("en", "goals", { name: "Savings goals", pages: { goals: "Goals" }, kpi: { saved: "Saved" } });
  i18n.addResourceBundle("en", "budget", { pages: { month: "Month", year: "Year" }, nav: "Budget" });
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <Shell pathname={pathname} catalog={{ ...catalog, widgets }} failed={failed} />
    </I18nextProvider>,
  );
}

const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((match) => match[1]);

describe("Shell", () => {
  it("lists Home, the plugins' entries by weight, then Settings", async () => {
    const html = await render("/");
    expect(links(html)).toEqual(["#content", "/", "/p/budget/month", "/p/budget/year", "/p/goals/goals", "/settings"]);
    expect(html).toContain("<summary");
    expect(html).toContain("Budget");
    expect(html).toMatch(/<h1[^>]*>Home<\/h1>/);
  });

  it("marks the current page and opens the group that holds it", async () => {
    const html = await render("/p/budget/year");
    expect(html).toMatch(/<a href="\/p\/budget\/year" aria-current="page"/);
    expect(html).not.toMatch(/<a href="\/" aria-current/);
    expect(html).toContain("<details open");
    expect(html).toMatch(/<h1[^>]*>Year<\/h1>/);
    // Built for a UI kit this shell does not run, so it is refused before any import.
    expect(html).toContain(`This page was built for Tansu UI ^9.0.0, and this server runs ${VERSION}.`);
    expect(await render("/")).not.toContain("<details open");
  });

  it("renders Settings, and not-found for an unknown path or a page the catalog lacks", async () => {
    const settings = await render("/settings");
    expect(settings).toMatch(/<h1[^>]*>Settings<\/h1>/);
    expect(settings).toMatch(/<a href="\/settings\/plugins\/goals"[^>]*>Savings goals<\/a>/);
    const pluginSettings = await render("/settings/plugins/goals");
    expect(pluginSettings).toMatch(/<h1[^>]*>Savings goals<\/h1>/);
    expect(pluginSettings).toContain('aria-busy="true"');
    expect(pluginSettings).toMatch(/<a href="\/settings" aria-current="page"/);
    expect(await render("/settings/plugins/budget")).toMatch(/<h1[^>]*>Page not found<\/h1>/);
    const section = await render("/settings/plugins");
    expect(section).toMatch(/<a href="\/settings\/plugins" aria-current="page"/);
    expect(await render("/settings/backups")).toContain("Your role cannot open this section.");
    expect(await render("/nowhere")).toMatch(/<h1[^>]*>Page not found<\/h1>/);
    expect(await render("/p/goals/secret")).toMatch(/<h1[^>]*>Page not found<\/h1>/);
  });

  it("gives every tappable element hover: and active: states", async () => {
    for (const path of ["/", "/p/goals/goals", "/nowhere", "/settings"]) {
      const html = await render(path);
      const tappable = [...html.matchAll(/<(a|summary|button)\b[^>]*>/g)].map((match) => match[0]);
      expect(tappable.length).toBeGreaterThan(0);
      for (const tag of tappable) expect(tag).toMatch(/class="[^"]*hover:[^"]*active:/);
    }
  });

  it("keeps the content column at min-w-0", async () => {
    expect(await render("/")).toMatch(/<main [^>]*class="[^"]*\bmin-w-0\b/);
  });

  it("names each page, and waits for the catalog before it says that one does not exist", async () => {
    const key = (path: string, from = catalog) => titleKey(parseRoute(path), from);
    expect(["/", "/settings", "/settings/users", "/nowhere"].map((path) => key(path))).toEqual([
      "home.title",
      "settings.title",
      "settings.section.users",
      "notFound.title",
    ]);
    expect(key("/p/goals/goals")).toBe("goals:pages.goals");
    expect(key("/settings/plugins/goals")).toBe("goals:name");
    expect(key("/p/goals/secret")).toBe("notFound.title");
    expect(key("/settings/plugins/none")).toBe("notFound.title");
    expect(key("/p/goals/goals", EMPTY_CATALOG)).toBeNull();
    const i18n = await createI18n({ language: "en" });
    const show = (failed: boolean) =>
      renderToStaticMarkup(
        <I18nextProvider i18n={i18n}>
          <Shell pathname="/p/goals/goals" catalog={EMPTY_CATALOG} failed={failed} />
        </I18nextProvider>,
      );
    expect(show(false)).not.toContain("Page not found");
    expect(show(false)).toContain('aria-busy="true"');
    expect(show(true)).toContain("Page not found");
    expect(await render("/p/goals/goals")).toContain('<main id="content" tabindex="-1" aria-label="Goals"');
  });

  it("says so when the catalog could not be loaded, in the user's language", async () => {
    expect(await render("/", { failed: true })).toContain("Plugin pages could not be loaded.");
    const italian = await render("/", { failed: true, language: "it" });
    expect(italian).toContain("Non è stato possibile caricare le pagine dei plugin.");
    expect(italian).toContain("Impostazioni");
  });
});

describe("declarative pages and Home widgets", () => {
  it("renders a spec page as a grid of blocks, each loading at first", async () => {
    const html = await render("/p/goals/goals");
    expect(html).toMatch(/<h1[^>]*>Goals<\/h1>/);
    expect(html).toContain('class="grid grid-cols-12 gap-grid"');
    expect(html).toContain('class="col-span-12 md:col-span-6"');
    expect(html).toContain("Saved");
    expect(html).toContain('aria-busy="true"');
  });

  it("waits for the user's saved layout before showing Home's widgets", async () => {
    const widgets = [{ plugin: "goals", id: "saved", title: "goals:widgets.saved", size: { w: 4, h: 2 }, spec: kpi }];
    const html = await render("/", { widgets });
    expect(html).toMatch(/<h1[^>]*>Home<\/h1>/);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("No widgets yet.");
  });
});

describe("a page with filters", () => {
  it("shows them above the blocks, with the values of the query string", async () => {
    const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
    const spec: PageSpec = {
      ...page("goals:pages.goals"),
      filters: [{ id: "period", input: "month-range", default: { last: 3 } }],
      blocks: [{ block: { ...kpi, data: { path: "kpi/saved", params: { from: { filter: "period.from" } } } } }],
    };
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <Shell
          pathname="/p/goals/goals"
          search="?period.from=2030-01&period.to=2030-02"
          failed={false}
          catalog={{
            ...catalog,
            pages: [{ plugin: "goals", id: "goals", title: "goals:pages.goals", kind: "spec", spec }],
          }}
        />
      </I18nextProvider>,
    );
    expect(html).toMatch(/<search.*value="2030-01".*value="2030-02".*<\/search>.*col-span-12/);
  });
});
