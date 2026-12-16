import { UnavailableSchema } from "@tansuhq/ui/spec";
import type { z } from "zod";

// Data for declarative blocks (docs/ui/declarative-spec.md, Data binding).
// A page owns one scope: identical requests share one fetch, and leaving the
// page aborts whatever is still in flight. A block turns the outcome into one
// of its states: loading, error, unavailable, empty or ready.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type DataScope = {
  /** The parsed JSON body of a GET to `url`, shared by every block that asks for the same URL; a failure is not kept. */
  load(url: string): Promise<unknown>;
  /** Aborts every request still in flight and forgets every answer; later loads fetch afresh. */
  abort(): void;
  /** Forgets every answer and tells every block to load again: after a form submits. */
  refresh(): void;
  /** Calls `listener` after each refresh; returns the function that stops it. */
  subscribe(listener: () => void): () => void;
  /** How many refreshes there have been: a block loads again when it changes. */
  generation(): number;
};

export class DataError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
  ) {
    super(`${url}: ${status}`);
  }
}

export function createDataScope(fetch: Fetch): DataScope {
  let controller = new AbortController();
  let generation = 0;
  const requests = new Map<string, Promise<unknown>>();
  const listeners = new Set<() => void>();
  const abort = () => {
    controller.abort();
    // React's strict mode unmounts and remounts once: the remount fetches again.
    controller = new AbortController();
    requests.clear();
  };
  return {
    load(url) {
      let request = requests.get(url);
      if (!request) {
        request = fetch(url, {
          signal: controller.signal,
          credentials: "same-origin",
          headers: { accept: "application/json" },
        })
          .then((response) => {
            if (!response.ok) throw new DataError(url, response.status);
            return response.json();
          })
          .catch((error: unknown) => {
            // A failure is not kept: asking again, as "load more" does, fetches again.
            if (requests.get(url) === request) requests.delete(url);
            throw error;
          });
        requests.set(url, request);
      }
      return request;
    },
    abort,
    refresh() {
      abort();
      generation += 1;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    generation: () => generation,
  };
}

export type Outcome = { status: "loading" } | { status: "failed" } | { status: "done"; body: unknown };

export type BlockView<T> =
  | { state: "loading" }
  | { state: "error"; problem: string }
  | { state: "unavailable"; key: string }
  | { state: "empty" }
  | { state: "ready"; data: T };

/** A block's state from its request's outcome: the body is checked against the block's response shape. */
export function blockView<T>(outcome: Outcome, schema: z.ZodType<T>, isEmpty: (data: T) => boolean): BlockView<T> {
  if (outcome.status === "loading") return { state: "loading" };
  if (outcome.status === "failed") return { state: "error", problem: "the request failed" };
  const unavailable = UnavailableSchema.safeParse(outcome.body);
  if (unavailable.success) return { state: "unavailable", key: unavailable.data.unavailable };
  const parsed = schema.safeParse(outcome.body);
  if (!parsed.success) return { state: "error", problem: `unexpected response: ${parsed.error.issues[0]?.message}` };
  return isEmpty(parsed.data) ? { state: "empty" } : { state: "ready", data: parsed.data };
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

/**
 * Starts a block's load through `scope` and reports the outcome, unless the
 * returned function ran first. An aborted request reports nothing: the page
 * is gone. A failure is logged for the plugin's author.
 */
export function startLoad(
  scope: Pick<DataScope, "load">,
  url: string,
  report: (outcome: Outcome) => void,
  log: (message: string) => void = console.error,
): () => void {
  let live = true;
  scope.load(url).then(
    (body) => {
      if (live) report({ status: "done", body });
    },
    (error: unknown) => {
      if (!live || isAbort(error)) return;
      log(`tansu: ${error instanceof Error ? error.message : String(error)}`);
      report({ status: "failed" });
    },
  );
  return () => {
    live = false;
  };
}
