// Settings → Plugins' catalog (M2-06): the registry's plugins, from
// GET /api/_tansu/plugins/catalog (admin only).

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type CatalogPlugin = {
  name: string;
  description: string | null;
  version: string;
  verified: boolean;
  /** The version this instance runs, or null. */
  installed: string | null;
};

export type Catalog = { plugins: CatalogPlugin[]; fetchedAt: string; stale: boolean };

export type CatalogState =
  { phase: "loading" } | { phase: "failed"; reason: "unreachable" | "other" } | { phase: "ready"; catalog: Catalog };

/** Loads the catalog into `report`; the returned function drops a late answer. */
export function startCatalog(fetch: Fetch, report: (state: CatalogState) => void): () => void {
  let live = true;
  fetch("/api/_tansu/plugins/catalog", { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(async (response): Promise<CatalogState> => {
      if (response.ok) return { phase: "ready", catalog: (await response.json()) as Catalog };
      return { phase: "failed", reason: response.status === 502 ? "unreachable" : "other" };
    })
    .catch((): CatalogState => ({ phase: "failed", reason: "other" }))
    .then((state) => live && report(state));
  return () => {
    live = false;
  };
}
