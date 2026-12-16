import { type ApiEnv, hasRole, type LoadedPlugin, type Role, requireRole } from "@tansuhq/core";
import type { Hono } from "hono";

// GET /api/_tansu/ui (M1-19): what the enabled plugins contribute to the
// shell, cut to the signed-in user's role. The shell builds the sidebar from
// `nav`; titles and groups stay i18n keys, so sorting by title happens there,
// in the user's language.

export type CatalogPage = { plugin: string; id: string; title: string; kind: "spec" | "module" };
export type CatalogWidget = { plugin: string; id: string; title: string; size: { w: number; h: number } };
export type CatalogNavEntry = {
  plugin: string;
  page: string;
  /** The page's title key. */
  title: string;
  icon: string;
  weight: number;
  group?: string;
};
export type UiCatalog = { pages: CatalogPage[]; widgets: CatalogWidget[]; nav: CatalogNavEntry[] };

/** The ready plugins' pages, widgets and nav entries that `role` may see, in load order. */
export function uiCatalog(plugins: readonly LoadedPlugin[], role: Role): UiCatalog {
  const catalog: UiCatalog = { pages: [], widgets: [], nav: [] };
  for (const { state, pluginId: plugin, manifest } of plugins) {
    const ui = manifest?.ui;
    if (state !== "ready" || !plugin || !ui) continue;
    const visible = new Map<string, string>();
    for (const page of ui.pages ?? []) {
      if (!hasRole(role, page.role ?? "viewer")) continue;
      visible.set(page.id, page.title);
      catalog.pages.push({ plugin, id: page.id, title: page.title, kind: page.module ? "module" : "spec" });
    }
    for (const widget of ui.widgets ?? [])
      catalog.widgets.push({ plugin, id: widget.id, title: widget.title, size: { ...widget.size } });
    for (const entry of ui.nav ?? []) {
      const title = visible.get(entry.page);
      if (title === undefined) continue;
      catalog.nav.push({
        plugin,
        page: entry.page,
        title,
        icon: entry.icon,
        weight: entry.weight,
        ...(entry.group ? { group: entry.group } : {}),
      });
    }
  }
  return catalog;
}

export function uiRoutes(api: Hono<ApiEnv>, plugins: readonly LoadedPlugin[]): void {
  api.get("/_tansu/ui", requireRole("viewer"), (c) => {
    const user = c.get("user");
    // requireRole has already turned an anonymous request away.
    const catalog = uiCatalog(plugins, user?.role ?? "viewer");
    c.header("Cache-Control", "no-store");
    return c.json(catalog);
  });
}
