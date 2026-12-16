import type { NavEntry } from "./nav.ts";

// What GET /api/_tansu/ui returns (apps/server/src/ui-catalog.ts), as the
// shell reads it.

export type CatalogPage = { plugin: string; id: string; title: string; kind: "spec" | "module" };
export type CatalogWidget = { plugin: string; id: string; title: string; size: { w: number; h: number } };
export type Catalog = { pages: CatalogPage[]; widgets: CatalogWidget[]; nav: NavEntry[] };

export const EMPTY_CATALOG: Catalog = Object.freeze({ pages: [], widgets: [], nav: [] }) as unknown as Catalog;

export const CATALOG_URL = "/api/_tansu/ui";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The signed-in user's catalog; an empty one when nobody is signed in yet. */
export async function loadCatalog(fetch: Fetch): Promise<Catalog> {
  const response = await fetch(CATALOG_URL, { credentials: "same-origin", headers: { accept: "application/json" } });
  if (response.status === 401) return EMPTY_CATALOG;
  if (!response.ok) throw new Error(`catalog: ${response.status}`);
  return (await response.json()) as Catalog;
}

/** The i18n namespaces the catalog's keys live in: `<namespace>:<key>`. */
export function namespacesOf(catalog: Catalog): string[] {
  const keys = [
    ...catalog.pages.map((page) => page.title),
    ...catalog.widgets.map((widget) => widget.title),
    ...catalog.nav.flatMap((entry) => (entry.group ? [entry.group] : [])),
  ];
  const namespaces = new Set<string>();
  for (const key of keys) {
    const separator = key.indexOf(":");
    if (separator > 0) namespaces.add(key.slice(0, separator));
  }
  return [...namespaces].sort();
}

export type CatalogState = { catalog: Catalog; failed: boolean };

/**
 * Loads the catalog and the namespaces its keys use, then reports it once;
 * an error reports an empty catalog marked failed. The returned function
 * drops a report that has not arrived yet, for a component that unmounts.
 */
export function watchCatalog(
  fetch: Fetch,
  loadNamespaces: (namespaces: string[]) => Promise<unknown>,
  report: (state: CatalogState) => void,
): () => void {
  let live = true;
  loadCatalog(fetch)
    .then(async (catalog) => {
      await loadNamespaces(namespacesOf(catalog));
      if (live) report({ catalog, failed: false });
    })
    .catch(() => {
      if (live) report({ catalog: EMPTY_CATALOG, failed: true });
    });
  return () => {
    live = false;
  };
}
