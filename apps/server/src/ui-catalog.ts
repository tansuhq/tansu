import { type ApiEnv, hasRole, type LoadedPlugin, type Role, requireRole } from "@tansuhq/core";
import { type Instance, visibleConfigSchema } from "@tansuhq/sdk";
import type { BlockSpec, PageSpec } from "@tansuhq/ui/spec";
import type { Hono } from "hono";
import type { ConfigSchemas } from "./plugin-config.ts";
import { type Specs, specKey } from "./specs.ts";

// GET /api/_tansu/ui (M1-19): what the enabled plugins contribute to the
// shell, cut to the signed-in user's role. The shell builds the sidebar from
// `nav`; titles and groups stay i18n keys, so sorting by title happens there,
// in the user's language. A declarative page or widget comes with its
// resolved spec (M1-21); one whose spec failed validation at boot is left
// out, and admins see why under `disabled`.

export type CatalogPage =
  | { plugin: string; id: string; title: string; kind: "spec"; spec: PageSpec }
  | {
      plugin: string;
      id: string;
      title: string;
      kind: "module";
      /** The page's ESM entry, served from the plugin's package (ADR 0023). */
      url: string;
      /** The `@tansuhq/ui` range the page was built against; the shell refuses to mount it outside that range. */
      sdk: string;
      /** The plugin's page stylesheet (ADR 0028), linked before the page mounts. */
      css?: string;
    };
export type CatalogWidget = {
  plugin: string;
  id: string;
  title: string;
  size: { w: number; h: number };
  spec: BlockSpec;
};
/** An installed theme plugin (M2-19): its stylesheet and the modes it declares. The shell's own theme is not listed. */
export type CatalogTheme = { id: string; title: string; css: string; modes: ("light" | "dark")[] };
export type DisabledItem = { plugin: string; kind: "page" | "widget"; id: string; reason: string };
/** What the shell needs to format values and show in Settings → Instance. */
export type CatalogInstance = Pick<Instance, "baseCurrency" | "currencyExponent" | "numberLocale" | "timeZone">;
export type CatalogNavEntry = {
  plugin: string;
  page: string;
  /** The page's title key. */
  title: string;
  icon: string;
  weight: number;
  group?: string;
};
export type UiCatalog = {
  instance: CatalogInstance;
  pages: CatalogPage[];
  widgets: CatalogWidget[];
  nav: CatalogNavEntry[];
  /** The installed themes every user may choose from, in load order. */
  themes: CatalogTheme[];
  /** Plugins with settings this user may see, for Settings → Plugins; `title` is the plugin's name key. */
  /** `review`, for admins only: the stored settings no longer fit the plugin's schema (M2-26). */
  settings: { plugin: string; title: string; review?: true }[];
  /** Admins only: pages and widgets whose spec failed validation at boot. */
  disabled?: DisabledItem[];
};

/** Where /plugins/<id>/<version>/… serves a file of the plugin's package (apps/server/src/plugin-assets.ts). */
export const pluginAssetUrl = (plugin: string, version: string, path: string): string =>
  ["/plugins", plugin, version, ...path.split("/")]
    .map((part, i) => (i === 0 ? part : encodeURIComponent(part)))
    .join("/");

/** The ready plugins' pages, widgets, nav entries and settings that `role` may see, in load order. */
export function uiCatalog(
  plugins: readonly LoadedPlugin[],
  role: Role,
  specs: Specs,
  instance: CatalogInstance,
  configSchemas: ConfigSchemas = new Map(),
  review: ReadonlyMap<string, unknown> = new Map(),
): UiCatalog {
  const { baseCurrency, currencyExponent, numberLocale, timeZone } = instance;
  const catalog: UiCatalog = {
    instance: { baseCurrency, currencyExponent, numberLocale, timeZone },
    pages: [],
    widgets: [],
    nav: [],
    themes: [],
    settings: [],
  };
  const disabled: DisabledItem[] = [];
  for (const { state, pluginId: plugin, manifest, version } of plugins) {
    const schema = plugin && state === "ready" ? configSchemas.get(plugin) : undefined;
    // An admin also sees a broken settings schema, to read why.
    if (
      schema &&
      (schema.ok ? Object.keys(visibleConfigSchema(schema.schema, role).properties).length > 0 : role === "admin")
    )
      catalog.settings.push({
        plugin: plugin as string,
        title: `${plugin}:name`,
        ...(role === "admin" && review.has(plugin as string) ? { review: true as const } : {}),
      });
    const theme = manifest?.kind === "theme" ? manifest.theme : undefined;
    if (state === "ready" && plugin && theme)
      catalog.themes.push({
        id: plugin,
        title: `${plugin}:name`,
        css: pluginAssetUrl(plugin, version ?? "", theme.css),
        modes: [...theme.modes],
      });
    const ui = manifest?.ui;
    if (state !== "ready" || !plugin || !ui) continue;
    const visible = new Map<string, string>();
    for (const page of ui.pages ?? []) {
      if (!hasRole(role, page.role ?? "viewer")) continue;
      const item = { plugin, id: page.id, title: page.title };
      if (page.module) {
        // The manifest schema requires ui.sdk beside a custom page.
        catalog.pages.push({
          ...item,
          kind: "module",
          url: pluginAssetUrl(plugin, version ?? "", page.module),
          sdk: ui.sdk ?? "",
          ...(ui.css ? { css: pluginAssetUrl(plugin, version ?? "", ui.css) } : {}),
        });
      } else {
        const resolved = specs.get(specKey(plugin, "page", page.id));
        if (!resolved?.ok) {
          disabled.push({ plugin, kind: "page", id: page.id, reason: resolved?.reason ?? "the spec was not read" });
          continue;
        }
        catalog.pages.push({ ...item, kind: "spec", spec: resolved.spec as PageSpec });
      }
      visible.set(page.id, page.title);
    }
    for (const widget of ui.widgets ?? []) {
      const resolved = specs.get(specKey(plugin, "widget", widget.id));
      if (!resolved?.ok) {
        disabled.push({ plugin, kind: "widget", id: widget.id, reason: resolved?.reason ?? "the spec was not read" });
        continue;
      }
      const spec = resolved.spec as BlockSpec;
      catalog.widgets.push({ plugin, id: widget.id, title: widget.title, size: { ...widget.size }, spec });
    }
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
  if (role === "admin") catalog.disabled = disabled;
  return catalog;
}

export function uiRoutes(
  api: Hono<ApiEnv>,
  plugins: readonly LoadedPlugin[],
  specs: Specs,
  /** Read on each request: setup changes it while the server runs. */
  instance: CatalogInstance | (() => CatalogInstance),
  configSchemas: ConfigSchemas = new Map(),
  /** Read on each request: a save clears a plugin's entry. */
  review: ReadonlyMap<string, unknown> = new Map(),
): void {
  api.get("/_tansu/ui", requireRole("viewer"), (c) => {
    const user = c.get("user");
    // requireRole has already turned an anonymous request away.
    const current = typeof instance === "function" ? instance() : instance;
    const catalog = uiCatalog(plugins, user?.role ?? "viewer", specs, current, configSchemas, review);
    c.header("Cache-Control", "no-store");
    return c.json(catalog);
  });
}
