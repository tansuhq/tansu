import { type NavPrefs, NavPrefsSchema } from "@tansuhq/ui/spec";
import { useSyncExternalStore } from "react";
import { createPreference, type Fetch, type PreferenceState, type PreferenceStore } from "./preference-store.ts";

// The signed-in user's sidebar preferences (M2-18), shared by the sidebar
// and the Settings section that edits them.

export const NAV_URL = "/api/_tansu/me/preferences/nav";

export type NavPrefsState = PreferenceState<NavPrefs>;
export type NavPrefsStore = PreferenceStore<NavPrefs>;

const EMPTY = { version: 1, order: [], hidden: [] } satisfies NavPrefs;

export const createNavPrefs = (fetch: Fetch): NavPrefsStore =>
  createPreference(fetch, { url: NAV_URL, schema: NavPrefsSchema, empty: EMPTY, label: "sidebar" });

export const navPrefs = createNavPrefs((url, init) => globalThis.fetch(url, init));

const SERVER: NavPrefsState = { prefs: null };

export function useNavPrefs(store: NavPrefsStore = navPrefs): NavPrefsState {
  return useSyncExternalStore(store.subscribe, store.get, () => SERVER);
}
