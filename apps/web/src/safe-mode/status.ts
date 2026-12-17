// Safe mode as the shell sees it (docs/plugin-api.md, Safe mode): the admin
// reads GET /api/_tansu/safe-mode once and gets a banner while it is on.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type SafeModeChange = { package: string; version: string; action: "install" | "uninstall"; at: string };

/** What GET /api/_tansu/safe-mode answers. */
export type SafeModeStatus = { active: false } | { active: true; change: SafeModeChange | null; log: string[] };

/** Reads the status into `report`, only when it is on; any failure reports nothing. The returned function drops a late answer. */
export function startSafeMode(fetch: Fetch, report: (status: SafeModeStatus) => void): () => void {
  let live = true;
  fetch("/api/_tansu/safe-mode", { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(async (response) => (response.ok ? ((await response.json()) as SafeModeStatus) : null))
    .catch(() => null)
    .then((status) => {
      if (live && status?.active) report(status);
    });
  return () => {
    live = false;
  };
}
