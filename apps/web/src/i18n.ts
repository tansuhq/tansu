import i18next, { type BackendModule, type i18n } from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./locales/en.json" with { type: "json" };
import it from "./locales/it.json" with { type: "json" };

// The shell's strings (namespace `tansu`) ship with the bundle; a plugin's
// namespace, its id, is fetched from the server on first use (docs/plugin-api.md,
// UI contributions). English is the fallback for every namespace.

export const LANGUAGES = ["en", "it"] as const;
export type Language = (typeof LANGUAGES)[number];
export const CORE_NAMESPACE = "tansu";

/** The first supported language in the browser's preferences, English otherwise. */
export function detectLanguage(preferred: readonly string[]): Language {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split("-")[0];
    const found = LANGUAGES.find((language) => language === base);
    if (found) return found;
  }
  return "en";
}

export const localeUrl = (namespace: string, language: string) =>
  `/api/_tansu/locales/${encodeURIComponent(namespace)}/${encodeURIComponent(language)}`;

type Fetch = (url: string) => Promise<Response>;

function pluginLocales(fetch: Fetch): BackendModule {
  return {
    type: "backend",
    init() {},
    read(language, namespace, callback) {
      fetch(localeUrl(namespace, language)).then(
        async (response) => {
          // A plugin without this language is not an error: English fills in.
          if (response.status === 404) return callback(null, {});
          if (!response.ok) return callback(new Error(`locales: ${namespace}/${language}: ${response.status}`), false);
          callback(null, await response.json());
        },
        (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), false),
      );
    },
  };
}

export async function createI18n(options: { language: Language; fetch?: Fetch }): Promise<i18n> {
  const instance = i18next.createInstance();
  await instance
    .use(pluginLocales(options.fetch ?? ((url) => globalThis.fetch(url))))
    .use(initReactI18next)
    .init({
      lng: options.language,
      fallbackLng: "en",
      supportedLngs: [...LANGUAGES],
      ns: [CORE_NAMESPACE],
      defaultNS: CORE_NAMESPACE,
      partialBundledLanguages: true,
      resources: { en: { [CORE_NAMESPACE]: en }, it: { [CORE_NAMESPACE]: it } },
      // React escapes what it renders.
      interpolation: { escapeValue: false },
      returnNull: false,
    });
  return instance;
}
