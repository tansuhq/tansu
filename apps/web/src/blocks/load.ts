import { useEffect, useState, useSyncExternalStore } from "react";
import { useScope } from "./context.ts";
import { type DataScope, type Outcome, startLoad } from "./data.ts";

// How a block loads its data through the page's scope: again whenever the
// scope refreshes, as it does after a form submits.

/** The URL `build` makes, or null when it throws: the server validated the spec, so that shows the error state. */
export function safeUrl(build: () => string): string | null {
  try {
    return build();
  } catch {
    return null;
  }
}

/** The scope's refresh count, re-rendering the block when it changes. */
export function useGeneration(scope: DataScope): number {
  return useSyncExternalStore(scope.subscribe, scope.generation, scope.generation);
}

export type Outcomes = { key: string; list: Outcome[] };

/** The URLs a block loads, as one comparable key. */
export const outcomesKey = (urls: readonly (string | null)[]) => JSON.stringify(urls);

/**
 * Starts loading every URL of `key` and reports each outcome into `set`, as
 * a state updater. Outcomes kept for the same key stay shown while a refresh
 * loads, so a block does not flash its skeleton. Returns the function that
 * stops reporting.
 */
export function loadAll(
  scope: Pick<DataScope, "load">,
  key: string,
  set: (update: (previous: Outcomes) => Outcomes) => void,
) {
  const list: (string | null)[] = JSON.parse(key);
  set((previous) =>
    previous.key === key && previous.list.length === list.length
      ? previous
      : { key, list: list.map(() => ({ status: "loading" })) },
  );
  const stops = list.map((url, index) =>
    url
      ? startLoad(scope, url, (outcome) =>
          set((previous) =>
            previous.key === key
              ? { key, list: previous.list.map((old, at) => (at === index ? outcome : old)) }
              : previous,
          ),
        )
      : undefined,
  );
  return () => {
    for (const stop of stops) stop?.();
  };
}

/** The outcomes to show for `urls`: a null URL is a failure, and anything not yet reported is loading. */
export function shownOutcomes(urls: readonly (string | null)[], outcomes: Outcomes): Outcome[] {
  const current = outcomes.key === outcomesKey(urls);
  return urls.map((url, index) =>
    url === null ? { status: "failed" } : ((current ? outcomes.list[index] : undefined) ?? { status: "loading" }),
  );
}

/** Loads each URL through the page's scope, again after each refresh, and tracks the outcomes in order. */
export function useOutcomes(urls: readonly (string | null)[]): Outcome[] {
  const scope = useScope();
  const generation = useGeneration(scope);
  const key = outcomesKey(urls);
  const [outcomes, setOutcomes] = useState<Outcomes>({ key: "", list: [] });
  // biome-ignore lint/correctness/useExhaustiveDependencies: generation is the refresh signal.
  useEffect(() => loadAll(scope, key, setOutcomes), [scope, key, generation]);
  return shownOutcomes(urls, outcomes);
}

/** Loads one URL; see useOutcomes. */
export function useOutcome(url: string | null): Outcome {
  return useOutcomes([url])[0] as Outcome;
}
