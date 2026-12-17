// Settings → Backups → Export (M2-11): the zip of every plugin's data, and
// the upload of one plugin's JSON export back through its import, at
// /api/_tansu/export and /api/_tansu/import.

import type { Picked } from "./restore.ts";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type ImportOutcome = { plugin: string; result: { inserted: number; updated: number; skipped: number } };

export type ImportState = { file: Picked | null; busy: boolean; code?: string; done?: ImportOutcome };

export type ImportAction =
  | { type: "pick"; file: Picked | null }
  | { type: "busy" }
  | { type: "answered"; result: ({ ok: true } & ImportOutcome) | { ok: false; code: string } };

export const IMPORT_START: ImportState = { file: null, busy: false };
export const EXPORT_HREF = "/api/_tansu/export";

export function importReducer(state: ImportState, action: ImportAction): ImportState {
  const { code: _code, done: _done, ...rest } = state;
  switch (action.type) {
    case "pick":
      return { ...rest, file: action.file };
    case "busy":
      return { ...rest, busy: true };
    case "answered":
      if (!action.result.ok) return { ...rest, busy: false, code: action.result.code };
      return { ...rest, busy: false, file: null, done: { plugin: action.result.plugin, result: action.result.result } };
  }
}

/** Sends the picked file as it is: a plugin export is already JSON. */
export async function uploadImport(fetch: Fetch, file: Blob) {
  const response = await fetch("/api/_tansu/import", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: file,
  });
  const body = (await response.json().catch(() => ({}))) as Partial<ImportOutcome> & { error?: { code?: string } };
  return response.ok && body.plugin && body.result
    ? { ok: true as const, plugin: body.plugin, result: body.result }
    : { ok: false as const, code: body.error?.code ?? "unknown" };
}

export type ImportEvents = { onPick: (file: Picked | null) => void; onSubmit: () => void };

export function importEvents(state: ImportState, dispatch: (action: ImportAction) => void, fetch: Fetch): ImportEvents {
  return {
    onPick: (file) => dispatch({ type: "pick", file }),
    onSubmit: () => {
      if (!state.file || state.busy) return;
      dispatch({ type: "busy" });
      uploadImport(fetch, state.file).then(
        (result) => dispatch({ type: "answered", result }),
        () => dispatch({ type: "answered", result: { ok: false, code: "offline" } }),
      );
    },
  };
}

/** The DOM handlers the view attaches, so they are tested without a DOM. */
export function importHandlers(events: ImportEvents) {
  return {
    pick: (event: { target: { files: ArrayLike<Picked> | null } }) => events.onPick(event.target.files?.[0] ?? null),
    submit: (event: { preventDefault(): void }) => {
      event.preventDefault();
      events.onSubmit();
    },
  };
}
