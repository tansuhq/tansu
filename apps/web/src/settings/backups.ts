// Settings → Backups (M2-10): whether and when scheduled backups run and how
// many stay, a backup on demand, and the list of backups to download, through
// /api/_tansu/backups. The state moves through `backupsReducer`.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Result<T> = { ok: true; value: T } | { ok: false; code: string; fields?: Record<string, string> };

export type BackupKind = "scheduled" | "manual" | "change";
export type Backup = { name: string; kind: BackupKind; at: string; bytes: number };
export const BACKUP_FREQUENCIES = ["off", "day", "week", "month"] as const;
export type BackupFrequency = (typeof BACKUP_FREQUENCIES)[number];
export type BackupSchedule = { every: BackupFrequency; time: string; keep: number };
/** The copies in the second folder (TANSU_BACKUP_COPY_DIR); null when the server has none. */
export type BackupCopy = {
  copiedAt: string | null;
  failed: { at: string; reason: "missing" | "denied" | "full" | "failed" } | null;
  running: boolean;
};
export type BackupsData = { backups: Backup[]; schedule: BackupSchedule; copy: BackupCopy | null };

/** The schedule as typed: `keep` stays a string until it is sent. */
export type Draft = { every: BackupFrequency; time: string; keep: string };

export type BackupsState =
  | { phase: "loading" }
  | { phase: "failed"; code: string }
  | {
      phase: "ready";
      backups: Backup[];
      schedule: BackupSchedule;
      copy: BackupCopy | null;
      draft: Draft;
      busy: boolean;
      code?: string;
      fields?: Record<string, string>;
      /** What the last finished request did, for a status line. */
      done?: "saved" | "taken";
    };

export type BackupsAction =
  | { type: "loaded"; result: Result<BackupsData> }
  | { type: "edit"; field: keyof Draft; value: string }
  | { type: "busy" }
  | { type: "saved"; result: Result<BackupSchedule> }
  | { type: "taken"; result: Result<BackupsData> };

const READ = { credentials: "same-origin" as const, headers: { accept: "application/json" } };
const send = (method: "POST" | "PUT", body: unknown): RequestInit => ({
  method,
  credentials: "same-origin",
  headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify(body),
});

async function answer<T>(response: Response, pick: (body: Record<string, unknown>) => T): Promise<Result<T>> {
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown> & {
    error?: { code?: string; fields?: Record<string, string> };
  };
  if (response.ok) return { ok: true, value: pick(body) };
  const refusal: Result<T> = { ok: false, code: body.error?.code ?? "unknown" };
  return body.error?.fields ? { ...refusal, fields: body.error.fields } : refusal;
}

export const loadBackups = async (fetch: Fetch) =>
  answer(await fetch("/api/_tansu/backups", READ), (body) => body as unknown as BackupsData);
export const saveSchedule = async (fetch: Fetch, schedule: BackupSchedule) =>
  answer(await fetch("/api/_tansu/backups/schedule", send("PUT", schedule)), (body) => body.schedule as BackupSchedule);
/** Takes a backup, then reads the list again, so retention shows as the server applied it. */
export async function takeBackup(fetch: Fetch): Promise<Result<BackupsData>> {
  const taken = await answer(await fetch("/api/_tansu/backups", send("POST", {})), () => true as const);
  return taken.ok ? loadBackups(fetch) : taken;
}

/** Where the browser downloads a backup from. */
export const backupHref = (name: string) => `/api/_tansu/backups/${encodeURIComponent(name)}`;

const draftOf = (schedule: BackupSchedule): Draft => ({
  every: schedule.every,
  time: schedule.time,
  keep: String(schedule.keep),
});

function refused(
  state: Extract<BackupsState, { phase: "ready" }>,
  result: { code: string; fields?: Record<string, string> },
) {
  const next = { ...state, busy: false, code: result.code };
  return result.fields ? { ...next, fields: result.fields } : next;
}

export function backupsReducer(state: BackupsState, action: BackupsAction): BackupsState {
  if (action.type === "loaded") {
    if (!action.result.ok) return { phase: "failed", code: action.result.code };
    const { backups, schedule, copy } = action.result.value;
    return { phase: "ready", backups, schedule, copy, draft: draftOf(schedule), busy: false };
  }
  if (state.phase !== "ready") return state;
  const { code: _code, fields: _fields, done: _done, ...rest } = state;
  switch (action.type) {
    case "edit":
      return { ...rest, draft: { ...state.draft, [action.field]: action.value } };
    case "busy":
      return { ...rest, busy: true };
    case "saved":
      return action.result.ok
        ? { ...rest, busy: false, schedule: action.result.value, draft: draftOf(action.result.value), done: "saved" }
        : refused(rest, action.result);
    case "taken":
      return action.result.ok
        ? { ...rest, busy: false, backups: action.result.value.backups, copy: action.result.value.copy, done: "taken" }
        : refused(rest, action.result);
  }
}

/** Loads the backups into `dispatch`; the returned function drops a late answer. */
export function startBackups(fetch: Fetch, dispatch: (action: BackupsAction) => void): () => void {
  let live = true;
  loadBackups(fetch).then(
    (result) => live && dispatch({ type: "loaded", result }),
    () => live && dispatch({ type: "loaded", result: { ok: false, code: "offline" } }),
  );
  return () => {
    live = false;
  };
}

export type BackupsEvents = {
  onEdit: (field: keyof Draft, value: string) => void;
  onSave: () => void;
  onTake: () => void;
};

/**
 * The schedule to save. A `keep` that is not a whole number goes to the server
 * as typed, so the server's check answers. Switched off, the time and `keep`
 * are not on the page, so the saved ones stay.
 */
const scheduleOf = (draft: Draft, saved: BackupSchedule): BackupSchedule =>
  draft.every === "off"
    ? { ...saved, every: "off" }
    : { every: draft.every, time: draft.time, keep: Number(draft.keep.trim() || Number.NaN) };

/** What each control does; one request at a time. */
export function backupsEvents(
  state: BackupsState,
  dispatch: (action: BackupsAction) => void,
  fetch: Fetch,
): BackupsEvents {
  const run = <T>(request: () => Promise<Result<T>>, done: (result: Result<T>) => BackupsAction) => {
    if (state.phase !== "ready" || state.busy) return;
    dispatch({ type: "busy" });
    request().then(
      (result) => dispatch(done(result)),
      () => dispatch(done({ ok: false, code: "offline" })),
    );
  };
  return {
    onEdit: (field, value) => dispatch({ type: "edit", field, value }),
    onSave: () =>
      state.phase === "ready" &&
      run(
        () => saveSchedule(fetch, scheduleOf(state.draft, state.schedule)),
        (result) => ({ type: "saved", result }),
      ),
    onTake: () =>
      run(
        () => takeBackup(fetch),
        (result) => ({ type: "taken", result }),
      ),
  };
}

/** The DOM handlers the view attaches, so they are tested without a DOM. */
export function backupsHandlers(events: BackupsEvents) {
  return {
    every: (event: { target: { value: string } }) => events.onEdit("every", event.target.value),
    time: (event: { target: { value: string } }) => events.onEdit("time", event.target.value),
    keep: (event: { target: { value: string } }) => events.onEdit("keep", event.target.value),
    save: (event: { preventDefault(): void }) => {
      event.preventDefault();
      events.onSave();
    },
  };
}

/** A backup's size in kB under a megabyte, else in MB with one decimal. */
export function formatSize(bytes: number, locale: string): string {
  const mb = bytes >= 1_000_000;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: mb ? "megabyte" : "kilobyte",
    maximumFractionDigits: mb ? 1 : 0,
  }).format(mb ? bytes / 1_000_000 : Math.max(1, Math.round(bytes / 1000)));
}
