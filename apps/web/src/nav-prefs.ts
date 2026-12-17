import { type NavPrefs, NavPrefsSchema } from "@tansuhq/ui/spec";
import { useSyncExternalStore } from "react";

// The signed-in user's sidebar preferences (M2-18), shared by the sidebar
// and the Settings section that edits them: loaded when a user signs in,
// changed optimistically, put back if the server refuses.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export const NAV_URL = "/api/_tansu/me/preferences/nav";

export type NavPrefsState = { prefs: NavPrefs | null; error?: string };

export type NavPrefsStore = {
  get: () => NavPrefsState;
  subscribe: (listener: () => void) => () => void;
  /** Reads the user's saved preferences; null when there are none or they cannot be read. */
  load: () => Promise<void>;
  /** Shows `prefs` at once and stores them; null goes back to the default. */
  save: (prefs: NavPrefs | null) => Promise<void>;
};

const EMPTY = { version: 1, order: [], hidden: [] } satisfies NavPrefs;

export function createNavPrefs(fetch: Fetch): NavPrefsStore {
  let state: NavPrefsState = { prefs: null };
  let loads = 0;
  const listeners = new Set<() => void>();
  const set = (next: NavPrefsState) => {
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
      let prefs: NavPrefs | null = null;
      try {
        const response = await fetch(NAV_URL, { credentials: "same-origin", headers: { accept: "application/json" } });
        const parsed = NavPrefsSchema.safeParse(
          response.ok ? ((await response.json()) as { value?: unknown }).value : null,
        );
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
        const response = await fetch(NAV_URL, {
          method: "PUT",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ value: prefs ?? EMPTY }),
        });
        if (response.ok) return;
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        set({ prefs: before, error: body.error?.message ?? `sidebar: ${response.status}` });
      } catch (error) {
        set({ prefs: before, error: (error as Error).message });
      }
    },
  };
}

export const navPrefs = createNavPrefs((url, init) => globalThis.fetch(url, init));

const SERVER: NavPrefsState = { prefs: null };

export function useNavPrefs(store: NavPrefsStore = navPrefs): NavPrefsState {
  return useSyncExternalStore(store.subscribe, store.get, () => SERVER);
}
