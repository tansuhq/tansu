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
