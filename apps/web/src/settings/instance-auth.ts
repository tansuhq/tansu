// Settings → Instance's sign-in block (M2-05): how users can sign in as this
// process runs, from GET /api/_tansu/instance/auth (admin only).

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type AuthStatus = {
  trustedHeader: { header: string; proxies: string[] } | null;
  passkeys: { enabled: true } | { enabled: false; reason: string };
};

export type AuthStatusState = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; status: AuthStatus };

/** Loads the status into `report`; the returned function drops a late answer. */
export function startAuthStatus(fetch: Fetch, report: (state: AuthStatusState) => void): () => void {
  let live = true;
  fetch("/api/_tansu/instance/auth", { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(async (response) =>
      response.ok
        ? { phase: "ready" as const, status: (await response.json()) as AuthStatus }
        : { phase: "failed" as const },
    )
    .catch(() => ({ phase: "failed" as const }))
    .then((state) => live && report(state));
  return () => {
    live = false;
  };
}
