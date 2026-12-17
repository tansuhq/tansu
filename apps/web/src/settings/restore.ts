// Settings → Backups → Restore (M2-11): the admin picks a SQLite file,
// confirms that it replaces every piece of data, and uploads it to
// /api/_tansu/restore; the server checks it, takes a backup and restarts.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** What the view needs from the picked file. */
export type Picked = Blob & { name: string };

export type RestoreState = {
  file: Picked | null;
  /** The admin ticked "this replaces all data". */
  confirmed: boolean;
  busy: boolean;
  code?: string;
  /** The server accepted the file and is restarting into it. */
  done?: { backup: string };
};

export type RestoreAction =
  | { type: "pick"; file: Picked | null }
  | { type: "confirm"; value: boolean }
  | { type: "busy" }
  | { type: "answered"; result: { ok: true; backup: string } | { ok: false; code: string } };

export const RESTORE_START: RestoreState = { file: null, confirmed: false, busy: false };

/** Where the admin downloads the whole database. */
export const DATABASE_HREF = "/api/_tansu/database";

export function restoreReducer(state: RestoreState, action: RestoreAction): RestoreState {
  const { code: _code, ...rest } = state;
  switch (action.type) {
    case "pick":
      return { ...rest, file: action.file, confirmed: false };
    case "confirm":
      return { ...rest, confirmed: action.value };
    case "busy":
      return { ...rest, busy: true };
    case "answered":
      return action.result.ok
        ? { ...rest, busy: false, done: { backup: action.result.backup } }
        : { ...rest, busy: false, code: action.result.code };
  }
}

/** Whether the upload may start: a file, the confirmation, nothing running, not already done. */
export const canRestore = (state: RestoreState) => state.file !== null && state.confirmed && !state.busy && !state.done;

/** Sends the file as the raw body, the way the server's upload route takes it. */
export async function uploadRestore(fetch: Fetch, file: Blob) {
  const response = await fetch("/api/_tansu/restore", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/vnd.sqlite3", accept: "application/json" },
    body: file,
  });
  const body = (await response.json().catch(() => ({}))) as { backup?: string; error?: { code?: string } };
  return response.ok
    ? { ok: true as const, backup: body.backup ?? "" }
    : { ok: false as const, code: body.error?.code ?? "unknown" };
}

export type RestoreEvents = {
  onPick: (file: Picked | null) => void;
  onConfirm: (value: boolean) => void;
  onSubmit: () => void;
};

export function restoreEvents(
  state: RestoreState,
  dispatch: (action: RestoreAction) => void,
  fetch: Fetch,
): RestoreEvents {
  return {
    onPick: (file) => dispatch({ type: "pick", file }),
    onConfirm: (value) => dispatch({ type: "confirm", value }),
    onSubmit: () => {
      if (!canRestore(state) || !state.file) return;
      dispatch({ type: "busy" });
      uploadRestore(fetch, state.file).then(
        (result) => dispatch({ type: "answered", result }),
        () => dispatch({ type: "answered", result: { ok: false, code: "offline" } }),
      );
    },
  };
}

/** The DOM handlers the view attaches, so they are tested without a DOM. */
export function restoreHandlers(events: RestoreEvents) {
  return {
    pick: (event: { target: { files: ArrayLike<Picked> | null } }) => events.onPick(event.target.files?.[0] ?? null),
    confirm: (event: { target: { checked: boolean } }) => events.onConfirm(event.target.checked),
    submit: (event: { preventDefault(): void }) => {
      event.preventDefault();
      events.onSubmit();
    },
  };
}
