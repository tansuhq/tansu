import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { PluginCatalogView } from "../src/settings/PluginCatalog.tsx";
import { type Catalog, type CatalogState, startCatalog } from "../src/settings/plugin-catalog.ts";
import { SettingsPage } from "../src/settings/SettingsPages.tsx";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

const catalog: Catalog = {
  plugins: [
    {
      name: "tansu-plugin-good",
      description: "A synthetic plugin",
      version: "1.2.0",
      verified: true,
      installed: "1.0.0",
    },
    { name: "@acme/tansu-plugin-other", description: null, version: "0.1.0", verified: false, installed: null },
  ],
  fetchedAt: "2030-01-02T03:04:05.000Z",
  stale: false,
};

describe("startCatalog", () => {
  it("reports the catalog, an unreachable registry or another failure, and drops a late answer", async () => {
    const states: CatalogState[] = [];
    const push = (state: CatalogState) => states.push(state);
    startCatalog(async () => new Response(JSON.stringify(catalog)), push);
    startCatalog(async () => new Response("{}", { status: 502 }), push);
    startCatalog(async () => new Response("{}", { status: 403 }), push);
    startCatalog(async () => {
      throw new TypeError("network");
    }, push);
    startCatalog(async () => new Response(JSON.stringify(catalog)), push)();
    await settle();
    expect(states).toHaveLength(4);
    expect(states).toContainEqual({ phase: "ready", catalog });
    expect(states).toContainEqual({ phase: "failed", reason: "unreachable" });
    expect(states.filter((s) => s.phase === "failed" && s.reason === "other")).toHaveLength(2);
  });
});

describe("PluginCatalogView", () => {
  it("marks verified plugins and warns on the others", async () => {
    const html = await render(<PluginCatalogView state={{ phase: "ready", catalog }} />);
    expect(html).toContain("tansu-plugin-good");
    expect(html).toContain("Verified");
    expect(html).toContain("Installed: 1.0.0");
    expect(html).toContain("A synthetic plugin");
    expect(html.match(/Not verified/g)).toHaveLength(1);
    expect(html).not.toContain('role="status"');
  });

  it("says when the list is old, empty, loading or out of reach, in Italian too", async () => {
    const stale = await render(
      <PluginCatalogView state={{ phase: "ready", catalog: { ...catalog, stale: true } }} />,
      "it",
    );
    expect(stale).toContain("Il registry non è raggiungibile in questo momento");
    expect(stale).toContain("2030");
    expect(stale).toContain("Non verificato");
    const empty = await render(<PluginCatalogView state={{ phase: "ready", catalog: { ...catalog, plugins: [] } }} />);
    expect(empty).toContain("The registry lists no plugins.");
    expect(await render(<PluginCatalogView state={{ phase: "loading" }} />)).toContain('aria-busy="true"');
    expect(await render(<PluginCatalogView state={{ phase: "failed", reason: "unreachable" }} />)).toContain(
      "TANSU_NPM_REGISTRY",
    );
    expect(await render(<PluginCatalogView state={{ phase: "failed", reason: "other" }} />)).toContain('role="alert"');
  });
});

describe("Settings → Plugins", () => {
  const instance = { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "en-US", timeZone: "UTC" };

  it("shows the catalog to admins only", async () => {
    const admin = await render(<SettingsPage section="plugins" userRole="admin" settings={[]} instance={instance} />);
    expect(admin).toContain("Available plugins");
    const editor = await render(
      <SettingsPage
        section="plugins"
        userRole="editor"
        settings={[{ plugin: "greeting", title: "greeting.settings" }]}
        instance={instance}
      />,
    );
    expect(editor).not.toContain("Available plugins");
  });
});
