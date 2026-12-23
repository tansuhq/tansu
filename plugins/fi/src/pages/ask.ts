import type { Answer } from "../answer.ts";

// What the page asks the plugin and what it changes on the way: plain
// functions, so that they are tested without a browser.

/** What the user moved, by parameter; everything else keeps its setting. */
export type Changes = Readonly<Record<string, string>>;
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export async function loadAnswer(fetch: Fetch, changes: Changes, signal?: AbortSignal): Promise<Answer> {
  const query = new URLSearchParams(changes).toString();
  const response = await fetch(`/api/p/fi/simulation${query ? `?${query}` : ""}`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`simulation: ${response.status}`);
  return (await response.json()) as Answer;
}

export type Asker = { ask(changes: Changes): void; stop(): void };

/**
 * Asks once the user stops moving for `wait` milliseconds, and reports the
 * latest question's answer alone: an older one that arrives later is
 * dropped. `null` is a request that failed.
 */
export function createAsker(fetch: Fetch, report: (answer: Answer | null) => void, wait = 120): Asker {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller = new AbortController();
  const stop = () => {
    clearTimeout(timer);
    controller.abort();
  };
  return {
    ask(changes) {
      stop();
      controller = new AbortController();
      const { signal } = controller;
      const settle = (answer: Answer | null) => {
        if (!signal.aborted) report(answer);
      };
      timer = setTimeout(() => {
        loadAnswer(fetch, changes, signal).then(settle, () => settle(null));
      }, wait);
    },
    stop,
  };
}

export type Outcome = { answer: Answer | null; failed: boolean };
/** A question that failed leaves the last answer in view. */
export const outcome = (last: Outcome, next: Answer | null): Outcome => ({
  answer: next ?? last.answer,
  failed: next === null,
});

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

/** Reads `<plugin>:<path>`, or a path of this plugin, in the first dictionary that has it. */
export function translator(dictionaries: Dictionaries): Translate {
  return (key, values = {}) => {
    const [plugin, path] = key.includes(":") ? (key.split(":", 2) as [string, string]) : ["fi", key];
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
