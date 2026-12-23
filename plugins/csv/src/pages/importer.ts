import { type Fetch, Refused } from "@tansuhq/ui/page";
import type { Setup } from "../routes.ts";
import type { Source } from "../sources.ts";
import { importRows, load, release, undo } from "./api.ts";
import { type Draft, mapDraft, openFile } from "./draft.ts";

// The page's state and what the user does to it, without React.

export type Progress = { sent: number; total: number };
/** A choice that waits for a yes: the page may not open a dialog of the browser's. */
export type Asked = { id: number; what: "undo" | "release" };
/** What became of the last thing the user did. */
export type Outcome =
  | { kind: "written"; inserted: number; updated: number; unchanged: number; rejected: Rejected[] }
  | { kind: "undone"; deleted: number }
  | { kind: "released"; released: number; dropped: number }
  | { kind: "refused"; key: string };
type Rejected = { line: number; reason: string };

export type State = {
  /** Null until the plugin answers. */
  setup: Setup | null;
  sources: Source[];
  draft: Draft | null;
  outcome: Outcome | null;
  asked: Asked | null;
  progress: Progress | null;
  busy: boolean;
};

export function createImporter(fetch: Fetch) {
  let state: State = {
    setup: null,
    sources: [],
    draft: null,
    outcome: null,
    asked: null,
    progress: null,
    busy: true,
  };
  const listeners = new Set<() => void>();
  const set = (part: Partial<State>) => {
    state = { ...state, ...part };
    for (const listener of listeners) listener();
  };

  /** Runs what the user asked for, reads the list again, and says how it went. */
  const run = async (work: () => Promise<Partial<State>>) => {
    set({ busy: true, outcome: null });
    const failed = (error: unknown): Partial<State> => ({
      outcome: { kind: "refused", key: error instanceof Refused ? error.key : "csv:errors.failed" },
    });
    const result = await work().catch(failed);
    const list = await load(fetch).catch(failed);
    set({ asked: null, progress: null, busy: false, ...list, ...result });
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,

    start: () => run(async () => ({})),

    /** Reads a file in the browser: only the rows the preview shows ever leave it. */
    async open(file: Pick<File, "name" | "arrayBuffer">) {
      if (!state.setup) return;
      const draft = openFile(file.name, new Uint8Array(await file.arrayBuffer()), state.setup);
      if (typeof draft === "string") set({ draft: null, outcome: { kind: "refused", key: draft } });
      else set({ draft, outcome: null });
    },
    change: (draft: Draft) => set({ draft }),

    async send() {
      const { draft, setup, busy } = state;
      if (!draft || !setup || busy) return;
      const { source, name, mapping, fileName } = draft;
      const { rows } = mapDraft(draft, setup);
      const progress = (sent: number) => set({ progress: { sent, total: rows.length } });
      progress(0);
      await run(async () => {
        const job = { ...(source && { id: source.id }), name, mapping, fileName, rows };
        return { draft: null, outcome: { kind: "written", ...(await importRows(fetch, job, progress)) } };
      });
    },

    ask: (asked: Asked | null) => set({ asked }),
    confirm: ({ id, what }: Asked) =>
      run(async () => ({
        // The file on its way in may have been for the import that is going.
        draft: state.draft?.source?.id === id ? null : state.draft,
        outcome:
          what === "undo"
            ? { kind: "undone", ...(await undo(fetch, id)) }
            : { kind: "released", ...(await release(fetch, id)) },
      })),
  };
}

export type Importer = ReturnType<typeof createImporter>;
