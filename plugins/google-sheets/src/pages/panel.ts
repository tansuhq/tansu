import type { Cell, Mapping } from "@tansuhq/sdk/tabular";
import { notationOf, tabMonth } from "@tansuhq/sdk/tabular";
import { startDraft } from "@tansuhq/ui/mapping";
import { askPlugin, type Fetch, Refused } from "@tansuhq/ui/page";
import type { Tab } from "../client.ts";
import type { Setup } from "../routes.ts";
import type { Link } from "../schema.ts";

// The page's state and what the user does to it, without React.

/** The spreadsheet whose tabs are on offer. */
export type Opened = { spreadsheetId: string; title: string; tabs: Tab[] };
/** A tab on its way in, or a connected one whose mapping is changing. */
export type Draft = {
  link: Link | null;
  /** The tab's number; null for every tab named as a month. */
  tabId: number | null;
  /** The tab shown: with many, the last month's. Its first rows, and how many it has. */
  tab: string;
  table: Cell[][];
  total: number;
  name: string;
  mapping: Mapping;
};
/** What became of the last thing the user did. */
export type Outcome = { kind: "saved" } | { kind: "removed"; deleted: number } | { kind: "refused"; key: string };

export type State = {
  /** Null until the plugin answers. */
  setup: Setup | null;
  links: Link[];
  opened: Opened | null;
  draft: Draft | null;
  outcome: Outcome | null;
  /** The link whose removal waits for a yes: the page may not open a dialog of the browser's. */
  asked: number | null;
  busy: boolean;
};

export function createPanel(fetch: Fetch) {
  const ask = askPlugin(fetch, "google-sheets");
  let state: State = {
    setup: null,
    links: [],
    opened: null,
    draft: null,
    outcome: null,
    asked: null,
    busy: true,
  };
  const listeners = new Set<() => void>();
  const set = (part: Partial<State>) => {
    state = { ...state, ...part };
    for (const listener of listeners) listener();
  };
  const failed = (error: unknown): Partial<State> => ({
    outcome: { kind: "refused", key: error instanceof Refused ? error.key : "google-sheets:errors.failed" },
  });
  const load = async (): Promise<Partial<State>> => {
    const [setup, { rows }] = await Promise.all([ask<Setup>("/setup"), ask<{ rows: Link[] }>("/links")]);
    return { setup, links: rows };
  };

  /** Runs what the user asked for, reads the list again, and says how it went. One thing at a time. */
  const run = async (work: () => Promise<Partial<State>>) => {
    set({ busy: true, outcome: null });
    const result = await work().catch(failed);
    const list = await load().catch(failed);
    set({ asked: null, busy: false, ...list, ...result });
  };

  const readTab = async (spreadsheetId: string, one: Tab | null) => {
    const { tab, rows, total } = await ask<{ tab: string; rows: Cell[][]; total: number }>("/table", "POST", {
      spreadsheetId,
      tab: one?.title ?? null,
    });
    if (rows.length < 2) throw new Refused("google-sheets:errors.emptyTab");
    return { tabId: one?.id ?? null, tab, table: rows, total };
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,

    start: () => run(async () => ({})),

    open: (url: string) => run(async () => ({ draft: null, opened: await ask<Opened>("/open", "POST", { url }) })),

    /** Reads a tab of the spreadsheet on offer, or the ones named as a month, and guesses how. */
    choose: (tabId: number | null) =>
      run(async () => {
        const { opened, setup } = state;
        const tab = opened?.tabs.find(({ id }) => id === tabId);
        if (!opened || !setup || (tabId !== null && !tab)) return {};
        const read = await readTab(opened.spreadsheetId, tab ?? null);
        const mapping = startDraft(
          read.table,
          setup.datasets[0] ?? "expenses",
          notationOf(setup.numberLocale),
          tabMonth(read.tab) !== null,
        );
        return { draft: { ...read, link: null, name: (tab ?? opened).title, mapping } };
      }),

    /** Shows a connected tab as it is now, with its mapping. */
    edit: (link: Link) =>
      run(async () => {
        const { tabs } = await ask<Opened>("/open", "POST", { url: link.spreadsheetId });
        const tab = tabs.find(({ id }) => id === link.tabId);
        if (!tab && link.tabId !== null) throw new Refused("google-sheets:problems.no_tab");
        const read = await readTab(link.spreadsheetId, tab ?? null);
        return { opened: null, draft: { ...read, link, name: link.name, mapping: link.mapping } };
      }),

    change: (draft: Draft) => set({ draft }),
    cancel: () => set({ draft: null }),

    save: () =>
      run(async () => {
        const { draft, opened } = state;
        if (!draft) return {};
        const { link, name, mapping, tabId } = draft;
        if (link) await ask("/links", "PATCH", { id: link.id, mapping });
        else await ask("/links", "POST", { name, mapping, spreadsheetId: opened?.spreadsheetId, tabId });
        return { draft: null, outcome: { kind: "saved" } };
      }),

    sync: ({ id }: Link) =>
      run(async () => {
        await ask("/links/sync", "POST", { id });
        return { outcome: { kind: "saved" } };
      }),
    pause: ({ id, paused }: Link) =>
      run(async () => {
        await ask("/links", "PATCH", { id, paused: !paused });
        return {};
      }),

    ask: (asked: number | null) => set({ asked }),
    remove: (id: number) =>
      run(async () => {
        const { deleted } = await ask<{ deleted: number }>("/links", "DELETE", { id });
        const { draft } = state;
        return { draft: draft?.link?.id === id ? null : draft, outcome: { kind: "removed", deleted } };
      }),
  };
}

export type Panel = ReturnType<typeof createPanel>;
