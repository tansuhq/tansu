type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The page's words: nested strings, by dotted key. */
export type Strings = Readonly<Record<string, unknown>>;
/** Each plugin's strings, the language to look in first. */
export type Dictionaries = Readonly<Record<string, readonly Strings[]>>;
export type Translate = (key: string, values?: Readonly<Record<string, string>>) => string;

const lookup = (strings: Strings | undefined, path: string): string | undefined => {
  let at: unknown = strings;
  for (const part of path.split(".")) at = (at as Strings | undefined)?.[part];
  return typeof at === "string" ? at : undefined;
};

/** Reads `<plugin>:<path>`, or a path of plugin `own`, in the first dictionary that has it. */
export function translator(own: string, dictionaries: Dictionaries): Translate {
  return (key, values = {}) => {
    const [plugin, path] = key.includes(":") ? (key.split(":", 2) as [string, string]) : [own, key];
    const text = (dictionaries[plugin] ?? []).map((strings) => lookup(strings, path)).find((found) => found) ?? key;
    return text.replace(/\{\{(\w+)\}\}/g, (all, name: string) => values[name] ?? all);
  };
}

/** A plugin's strings in `language`, then in English; what does not load is left out. */
export async function loadStrings(fetch: Fetch, plugin: string, language: string): Promise<Strings[]> {
  const load = async (lang: string): Promise<Strings[]> => {
    try {
      const response = await fetch(`/api/_tansu/locales/${plugin}/${lang}`, { credentials: "same-origin" });
      return response.ok ? [(await response.json()) as Strings] : [];
    } catch {
      return [];
    }
  };
  return (await Promise.all([...new Set([language, "en"])].map(load))).flat();
}

/** Reports the strings of every plugin named, together; what it returns cancels that. */
export function watchStrings(
  fetch: Fetch,
  plugins: readonly string[],
  language: string,
  report: (dictionaries: Dictionaries) => void,
): () => void {
  let current = true;
  Promise.all(plugins.map((plugin) => loadStrings(fetch, plugin, language))).then((all) => {
    if (current) report(Object.fromEntries(plugins.map((plugin, i) => [plugin, all[i] ?? []])));
  });
  return () => {
    current = false;
  };
}
