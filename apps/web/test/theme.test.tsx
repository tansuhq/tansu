import type { ThemePref } from "@tansuhq/ui/spec";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { AppearanceSection, AppearanceView, choose, onRadio, saveTheme } from "../src/settings/AppearanceSection.tsx";
import {
  activeModes,
  applyTheme,
  createThemePref,
  DEFAULT_THEME,
  resolveTheme,
  THEME_URL,
  type ThemeChoice,
  themeChoices,
  themeSheet,
} from "../src/theme.ts";

const harbour = {
  id: "harbour",
  title: "harbour:name",
  css: "/plugins/harbour/1.0.0/theme.css",
  modes: ["light"] as const,
};
const dusk = { id: "dusk", title: "dusk:name", css: "/plugins/dusk/1.0.0/theme.css", modes: ["dark"] as const };
const pref = (theme: string): ThemePref => ({ version: 1, theme });

describe("themeChoices and resolveTheme", () => {
  it("offer the shell's theme first, then each installed one, and never a second default", () => {
    expect(themeChoices().map((choice) => choice.id)).toEqual(["default"]);
    const choices = themeChoices([harbour, { ...dusk, id: "default" }, dusk]);
    expect(choices.map((choice) => choice.id)).toEqual(["default", "harbour", "dusk"]);
  });

  it("pick the user's theme, or the shell's when there is none or it was removed", () => {
    const choices = themeChoices([harbour]);
    expect(resolveTheme(pref("harbour"), choices)).toBe(harbour);
    expect(resolveTheme(pref("dusk"), choices)).toBe(DEFAULT_THEME);
    expect(resolveTheme(null, choices)).toBe(DEFAULT_THEME);
  });
});

type FakeLink = {
  href: string;
  rel: string;
  marked: boolean;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  remove(): void;
  setAttribute(name: string): void;
};

function fakeDocument() {
  const links: FakeLink[] = [];
  const doc = {
    createElement: () => {
      const link: FakeLink = {
        href: "",
        rel: "",
        marked: false,
        onload: null,
        onerror: null,
        remove: () => links.splice(links.indexOf(link), 1),
        setAttribute: (name) => {
          link.marked = name === "data-tansu-theme";
        },
      };
      return link;
    },
    querySelectorAll: () => links.filter((link) => link.marked),
    head: { append: (link: FakeLink) => links.push(link) },
  };
  return { doc, links };
}

describe("themeSheet", () => {
  it("adds the new stylesheet and drops the old one only once the new one loaded", async () => {
    const { doc, links } = fakeDocument();
    const setSheet = themeSheet(doc as never);
    const first = setSheet(harbour.css);
    expect(links.map((link) => link.href)).toEqual([harbour.css]);
    links[0]?.onload?.();
    await first;
    const second = setSheet(dusk.css);
    expect(links.map((link) => link.href)).toEqual([harbour.css, dusk.css]);
    links[1]?.onerror?.();
    await second;
    expect(links.map((link) => link.href)).toEqual([dusk.css]);
    expect(links[0]?.rel).toBe("stylesheet");
  });

  it("keeps a stylesheet already in place, and removes it for the shell's theme", async () => {
    const { doc, links } = fakeDocument();
    const setSheet = themeSheet(doc as never);
    const first = setSheet(harbour.css);
    links[0]?.onload?.();
    await first;
    await setSheet(harbour.css);
    expect(links).toHaveLength(1);
    await setSheet(null);
    expect(links).toHaveLength(0);
  });
});

describe("applyTheme", () => {
  it("links the stylesheet, then sets data-theme and a mode the theme declares", async () => {
    const root = { dataset: {} as DOMStringMap };
    const sheets: (string | null)[] = [];
    const setSheet = async (url: string | null) => {
      sheets.push(url);
    };
    await applyTheme(root, harbour, true, setSheet);
    expect(sheets).toEqual([harbour.css]);
    expect(root.dataset).toEqual({ theme: "harbour", mode: "light" });
    expect(activeModes()).toEqual(["light"]);
    await applyTheme(root, DEFAULT_THEME as ThemeChoice, true, setSheet);
    expect(sheets).toEqual([harbour.css, null]);
    expect(root.dataset).toEqual({ theme: "default", mode: "dark" });
    expect(activeModes()).toEqual(["light", "dark"]);
  });
});

describe("the theme preference", () => {
  it("loads the user's theme, stores a new one, and puts it back when refused", async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    let refuse = false;
    const store = createThemePref(async (url, init) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (method === "GET") return Response.json({ value: pref("harbour") });
      return refuse
        ? Response.json({ error: { message: "no" } }, { status: 400 })
        : new Response(null, { status: 204 });
    });
    await store.load();
    expect(store.get().prefs).toEqual(pref("harbour"));
    await store.save(choose("dusk"));
    expect(store.get().prefs).toEqual(pref("dusk"));
    refuse = true;
    await store.save(null);
    expect(store.get()).toEqual({ prefs: pref("dusk"), error: "no" });
    expect(calls.map((call) => [call.url, call.method])).toEqual([
      [THEME_URL, "GET"],
      [THEME_URL, "PUT"],
      [THEME_URL, "PUT"],
    ]);
    expect(calls[2]?.body).toEqual({ value: pref("default") });
  });
});

async function render(element: React.ReactElement, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  i18n.addResourceBundle(language, "harbour", { name: "Harbour" });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{element}</I18nextProvider>);
}

describe("AppearanceView", () => {
  it("lists the themes as radios with the user's checked, and a save failure", async () => {
    const html = await render(
      <AppearanceView choices={themeChoices([harbour])} current="harbour" error="down" onChoose={() => {}} />,
    );
    expect(html).toMatch(/<input type="radio" name="theme" value="default"\/>Tansu \(built in\)/);
    expect(html).toMatch(/<input type="radio" name="theme" checked="" value="harbour"\/>Harbour/);
    expect(html).not.toContain("No other theme is installed.");
    expect(html).toMatch(/<p role="alert"[^>]*>[^<]*down<\/p>/);
  });

  it("says when the shell's theme is the only one, in Italian too", async () => {
    const html = await render(<AppearanceView choices={themeChoices()} current="default" onChoose={() => {}} />, "it");
    expect(html).toContain('checked="" value="default"');
    expect(html).toContain("Tansu (integrata)");
    expect(html).toContain("Non ci sono altre theme installate.");
  });
});

describe("AppearanceSection", () => {
  it("renders the default on the server, and a pick stores the radio's theme", async () => {
    const saved: (ThemePref | null)[] = [];
    const store = createThemePref(async () => new Response(null, { status: 204 }));
    const html = await render(<AppearanceSection themes={[harbour]} store={store} />);
    expect(html).toContain('checked="" value="default"');
    expect(html).toContain('value="harbour"');
    const spy = { ...store, save: async (prefs: ThemePref | null) => void saved.push(prefs) };
    onRadio(saveTheme(spy))({ currentTarget: { value: "dusk" } });
    expect(saved).toEqual([pref("dusk")]);
  });
});
