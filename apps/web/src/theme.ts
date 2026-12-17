import { type ThemePref, ThemePrefSchema } from "@tansuhq/ui/spec";
import { useSyncExternalStore } from "react";
import type { CatalogTheme } from "./catalog.ts";
import { type ColourMode, DARK_QUERY, modeFor } from "./color-scheme.ts";
import { createPreference, type Fetch, type PreferenceState, type PreferenceStore } from "./preference-store.ts";

// Each user's theme (M2-19, docs/theming.md): the shell's own, or an
// installed theme plugin. Switching links the theme's stylesheet after the
// shell's, so its custom properties win, then sets `data-theme` and a mode
// the theme declares on the root. Charts watch both attributes and rebuild.

export type ThemeChoice = { id: string; title: string; css: string | null; modes: readonly ColourMode[] };

/** The theme the shell ships in its own stylesheet. */
export const DEFAULT_THEME: ThemeChoice = Object.freeze({
  id: "default",
  title: "settings.appearance.default",
  css: null,
  modes: Object.freeze(["light", "dark"] as const),
});

/** What a user may choose: the shell's theme first, then each installed one. */
export function themeChoices(themes: readonly CatalogTheme[] = []): ThemeChoice[] {
  return [DEFAULT_THEME, ...themes.filter((theme) => theme.id !== DEFAULT_THEME.id)];
}

/** The user's theme, or the shell's when there is no choice or it is no longer installed. */
export function resolveTheme(pref: ThemePref | null, choices: readonly ThemeChoice[]): ThemeChoice {
  return choices.find((choice) => choice.id === pref?.theme) ?? DEFAULT_THEME;
}

/** Puts a theme's stylesheet in place (null: the shell's alone), settled once it loaded or failed. */
export type SetThemeSheet = (url: string | null) => Promise<void>;

type SheetLink = { href: string; onload: (() => void) | null; onerror: (() => void) | null; remove(): void };
type SheetDocument = {
  createElement(tag: "link"): SheetLink & { rel: string; setAttribute(name: string, value: string): void };
  querySelectorAll(selector: string): Iterable<SheetLink>;
  head: { append(node: never): void };
};

const MARK = "data-tansu-theme";

/**
 * One `<link data-tansu-theme>` in `doc`: a new URL adds its link and, once it
 * loaded, removes the old one, so the page never shows the default between
 * two themes; null removes it.
 */
export function themeSheet(doc: SheetDocument): SetThemeSheet {
  return (url) => {
    const old = [...doc.querySelectorAll(`link[${MARK}]`)];
    if (url === null) {
      for (const link of old) link.remove();
      return Promise.resolve();
    }
    if (old.length === 1 && old[0]?.href.endsWith(url)) return Promise.resolve();
    return new Promise((resolve) => {
      const link = doc.createElement("link");
      link.rel = "stylesheet";
      link.setAttribute(MARK, "");
      const done = () => {
        for (const previous of old) previous.remove();
        resolve();
      };
      link.onload = done;
      link.onerror = done;
      link.href = url;
      doc.head.append(link as never);
    });
  };
}

let active: readonly ColourMode[] = DEFAULT_THEME.modes;

/** The modes the theme on the page declares, for the colour-scheme follower. */
export const activeModes = (): readonly ColourMode[] => active;

/** Shows `choice`: its stylesheet first, then `data-theme` and the mode to use with the system's `dark`. */
export async function applyTheme(
  root: { dataset: DOMStringMap },
  choice: ThemeChoice,
  dark: boolean,
  setSheet: SetThemeSheet,
): Promise<void> {
  await setSheet(choice.css);
  active = choice.modes;
  root.dataset.theme = choice.id;
  root.dataset.mode = modeFor(dark, choice.modes);
}

/** Applies `choice` to this document, with the system's colour scheme. */
export const showTheme = (choice: ThemeChoice): Promise<void> =>
  applyTheme(document.documentElement, choice, matchMedia(DARK_QUERY).matches, themeSheet(document as never));

export const THEME_URL = "/api/_tansu/me/preferences/theme";

export type ThemePrefStore = PreferenceStore<ThemePref>;

export const createThemePref = (fetch: Fetch): ThemePrefStore =>
  createPreference(fetch, {
    url: THEME_URL,
    schema: ThemePrefSchema,
    empty: { version: 1, theme: DEFAULT_THEME.id },
    label: "theme",
  });

export const themePref = createThemePref((url, init) => globalThis.fetch(url, init));

const SERVER: PreferenceState<ThemePref> = { prefs: null };

export function useThemePref(store: ThemePrefStore = themePref): PreferenceState<ThemePref> {
  return useSyncExternalStore(store.subscribe, store.get, () => SERVER);
}
