// Settings → Instance → Updates (M2-22): this version and the last daily
// check of the release manifest, from /api/_tansu/instance/updates.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type UpdateInfo = {
  enabled: boolean;
  current: string;
  latest: string | null;
  notes: string | null;
  status: "newer" | "current" | "ahead" | "failed" | null;
  checkedAt: string | null;
};

export type UpdatesState = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; info: UpdateInfo };

const READ = { credentials: "same-origin" as const, headers: { accept: "application/json" } };

/** Loads the update status once and hands the state to `done`; returns the cleanup for an effect. */
export function startUpdates(fetch: Fetch, done: (state: UpdatesState) => void): () => void {
  let live = true;
  void (async () => {
    let state: UpdatesState;
    try {
      const response = await fetch("/api/_tansu/instance/updates", READ);
      state = response.ok ? { phase: "ready", info: (await response.json()) as UpdateInfo } : { phase: "failed" };
    } catch {
      state = { phase: "failed" };
    }
    if (live) done(state);
  })();
  return () => {
    live = false;
  };
}

/** The i18n key of the sentence that sums the check up. */
export function updateSummary(info: UpdateInfo): string {
  if (!info.enabled) return "settings.updates.off";
  return `settings.updates.status.${info.status ?? "pending"}`;
}
