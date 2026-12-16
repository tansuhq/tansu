import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { App, AppView } from "../src/App.tsx";
import { EMPTY_CATALOG } from "../src/catalog.ts";
import { createI18n, detectLanguage, localeUrl } from "../src/i18n.ts";

const notFound = async () => new Response("{}", { status: 404 });

describe("detectLanguage", () => {
  it("picks the first supported language the browser prefers, English otherwise", () => {
    expect(detectLanguage(["it-IT", "en"])).toBe("it");
    expect(detectLanguage(["de-DE", "it"])).toBe("it");
    expect(detectLanguage(["EN-gb"])).toBe("en");
    expect(detectLanguage(["fr"])).toBe("en");
    expect(detectLanguage([])).toBe("en");
  });
});

describe("createI18n", () => {
  it("bundles the core namespace in English and Italian", async () => {
    const en = await createI18n({ language: "en", fetch: notFound });
    const it_ = await createI18n({ language: "it", fetch: notFound });
    expect(en.t("tansu:app.loading")).toBe("Loading…");
    expect(it_.t("tansu:app.loading")).toBe("Caricamento…");
  });

  it("uses English plurals, and Italian's one, many and other", async () => {
    const en = await createI18n({ language: "en", fetch: notFound });
    const it_ = await createI18n({ language: "it", fetch: notFound });
    expect([1, 2].map((count) => en.t("tansu:plugins.count", { count }))).toEqual(["1 plugin", "2 plugins"]);
    expect([1, 2, 1_000_000].map((count) => it_.t("tansu:plugins.count", { count }))).toEqual([
      "1 plugin",
      "2 plugin",
      "1000000 di plugin",
    ]);
  });

  it("loads a plugin's namespace from the server, falling back to English", async () => {
    const asked: string[] = [];
    const fetch = async (url: string) => {
      asked.push(url);
      if (url === localeUrl("greeting-provider", "it")) return new Response("{}", { status: 404 });
      return Response.json({ name: "Greeting provider" });
    };
    const i18n = await createI18n({ language: "it", fetch });
    await i18n.loadNamespaces("greeting-provider");
    expect(i18n.t("greeting-provider:name")).toBe("Greeting provider");
    expect(asked.sort()).toEqual([
      "/api/_tansu/locales/greeting-provider/en",
      "/api/_tansu/locales/greeting-provider/it",
    ]);
  });

  it("shows the key when a plugin's strings cannot be loaded", async () => {
    const i18n = await createI18n({
      language: "en",
      fetch: async () => {
        throw new TypeError("offline");
      },
    });
    await i18n.loadNamespaces("greeting-provider");
    expect(i18n.t("greeting-provider:name")).toBe("name");
  });
});

describe("App", () => {
  it("renders its strings in the chosen language", async () => {
    const i18n = await createI18n({ language: "it", fetch: notFound });
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <AppView
          session={{ phase: "signed-in", user: { id: 1, username: "ada", role: "admin" } }}
          pathname="/"
          search=""
          catalog={{ catalog: EMPTY_CATALOG, failed: false }}
          signedIn={() => {}}
          signOut={() => {}}
        />
      </I18nextProvider>,
    );
    expect(html).toContain("Impostazioni");
    expect(html).toContain(">Esci</button>");
    expect(html).toContain('lang="it"');
    // Before the session is known, the loading line is Italian too.
    expect(
      renderToStaticMarkup(
        <I18nextProvider i18n={i18n}>
          <App />
        </I18nextProvider>,
      ),
    ).toContain("Caricamento");
  });
});
