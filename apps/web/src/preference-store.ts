import type { z } from "zod";

// One of the signed-in user's preferences (/api/_tansu/me/preferences/<key>),
// shared by whatever shows it and the Settings section that edits it: loaded
// when a user signs in, changed optimistically, put back if the server refuses.

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type PreferenceState<T> = { prefs: T | null; error?: string };

export type PreferenceStore<T> = {
  get: () => PreferenceState<T>;
  subscribe: (listener: () => void) => () => void;
  /** Reads the user's saved value; null when there is none or it cannot be read. */
  load: () => Promise<void>;
  /** Shows `prefs` at once and stores them; null goes back to the default. */
  save: (prefs: T | null) => Promise<void>;
};

export function createPreference<T>(
  fetch: Fetch,
  {
    url,
    schema,
    empty,
    label,
  }: {
    url: string;
    schema: z.ZodType<T>;
    /** What a reset to the default stores. */
    empty: T;
    /** Names the preference in an error without a server message. */
    label: string;
  },
): PreferenceStore<T> {
  let state: PreferenceState<T> = { prefs: null };
  let loads = 0;
  const listeners = new Set<() => void>();
  const set = (next: PreferenceState<T>) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load: async () => {
      const mine = ++loads;
      let prefs: T | null = null;
      try {
        const response = await fetch(url, { credentials: "same-origin", headers: { accept: "application/json" } });
        const parsed = schema.safeParse(response.ok ? ((await response.json()) as { value?: unknown }).value : null);
        prefs = parsed.success ? parsed.data : null;
      } catch {
        prefs = null;
      }
      // A later load (another user signed in) wins.
      if (mine === loads) set({ prefs });
    },
    save: async (prefs) => {
      const before = state.prefs;
      set({ prefs });
      try {
        const response = await fetch(url, {
          method: "PUT",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ value: prefs ?? empty }),
        });
        if (response.ok) return;
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        set({ prefs: before, error: body.error?.message ?? `${label}: ${response.status}` });
      } catch (error) {
        set({ prefs: before, error: (error as Error).message });
      }
    },
  };
}
