import type { BlockSpec, PageSpec } from "@tansuhq/ui/spec";
import type { NavEntry } from "./nav.ts";

// What GET /api/_tansu/ui returns (apps/server/src/ui-catalog.ts), as the
// shell reads it.

/** A custom page: an ESM module at `url`, built against the `@tansuhq/ui` range `sdk`, styled by `css` when given. */
export type CatalogModulePage = {
  plugin: string;
  id: string;
  title: string;
  kind: "module";
  url: string;
  sdk: string;
  css?: string;
};
export type CatalogPage =
  { plugin: string; id: string; title: string; kind: "spec"; spec: PageSpec } | CatalogModulePage;
export type CatalogWidget = {
  plugin: string;
  id: string;
  title: string;
  size: { w: number; h: number };
  spec: BlockSpec;
};
/** An installed theme plugin: its stylesheet's URL and the colour modes it declares. */
export type CatalogTheme = { id: string; title: string; css: string; modes: readonly ("light" | "dark")[] };
export type CatalogInstance = {
  baseCurrency: string;
  currencyExponent: number;
  numberLocale: string;
  timeZone: string;
};
export type Catalog = {
  instance: CatalogInstance;
  pages: CatalogPage[];
  widgets: CatalogWidget[];
  nav: NavEntry[];
  /** Plugins with settings this user may see; `review` (admins only): stored values no longer fit the schema. */
  settings: { plugin: string; title: string; review?: true }[];
  /** The installed theme plugins; absent from an older server. */
  themes?: CatalogTheme[];
  disabled?: { plugin: string; kind: "page" | "widget"; id: string; reason: string }[];
};

/** Until the catalog arrives, or with nobody signed in: nothing to show, and the server's provisional number settings. */
export const EMPTY_CATALOG: Catalog = Object.freeze({
  instance: Object.freeze({ baseCurrency: "EUR", currencyExponent: 2, numberLocale: "en-US", timeZone: "UTC" }),
  pages: [],
  widgets: [],
  nav: [],
  settings: [],
}) as unknown as Catalog;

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
    // A plugin with settings and no page still names itself in Settings.
    ...catalog.settings.map((entry) => entry.title),
    // Each installed theme is named in Settings → Appearance.
    ...(catalog.themes ?? []).map((theme) => theme.title),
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
