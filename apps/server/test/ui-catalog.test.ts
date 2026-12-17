import type { ApiEnv, LoadedPlugin } from "@tansuhq/core";
import type { PluginManifest } from "@tansuhq/sdk";
import type { KpiSpec, PageSpec, ResolvedSpec } from "@tansuhq/ui/spec";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { specKey } from "../src/specs.ts";
import { pluginAssetUrl, type UiCatalog, uiCatalog, uiRoutes } from "../src/ui-catalog.ts";

function plugin(id: string, ui: PluginManifest["ui"], state: LoadedPlugin["state"] = "ready"): LoadedPlugin {
  return {
    packageName: `tansu-plugin-${id}`,
    pluginId: id,
    version: "1.0.0",
    source: "standard",
    state,
    reason: null,
    manifest: { manifest: 1, id, kind: "domain", runtimes: ["node"], ui } as PluginManifest,
    registrations: null,
  };
}

const goals = plugin("goals", {
  sdk: "^0.1.0",
  css: "ui/pages.css",
  pages: [
    { id: "overview", title: "goals:pages.overview", spec: "ui/overview.page.json" },
    { id: "simulator", title: "goals:pages.simulator", module: "ui/simulator.js", role: "editor" },
    { id: "audit", title: "goals:pages.audit", spec: "ui/audit.page.json", role: "admin" },
    { id: "broken", title: "goals:pages.broken", spec: "ui/broken.page.json" },
  ],
  widgets: [
    { id: "progress", title: "goals:widgets.progress", spec: "ui/progress.widget.json", size: { w: 4, h: 2 } },
    { id: "unread", title: "goals:widgets.unread", spec: "ui/unread.widget.json", size: { w: 4, h: 2 } },
  ],
  nav: [
    { page: "overview", icon: "target", weight: 60, group: "goals:nav.group" },
    { page: "simulator", icon: "chart-line", weight: 70, group: "goals:nav.group" },
    { page: "audit", icon: "shield", weight: 90 },
    { page: "broken", icon: "shield", weight: 95 },
  ],
});

const kpi: KpiSpec = { spec: 1, type: "kpi", title: "goals:kpi.saved", data: { path: "kpi/saved" }, format: "money" };
const page = (title: string): PageSpec => ({ spec: 1, type: "page", title, blocks: [{ block: kpi }] });
const specs = new Map<string, ResolvedSpec>([
  [specKey("goals", "page", "overview"), { ok: true, spec: page("goals:pages.overview") }],
  [specKey("goals", "page", "audit"), { ok: true, spec: page("goals:pages.audit") }],
  [specKey("goals", "page", "broken"), { ok: false, reason: "ui/broken.page.json at blocks: too small" }],
  [specKey("goals", "widget", "progress"), { ok: true, spec: kpi }],
]);
const instance = { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "it-IT", timeZone: "UTC" };

describe("uiCatalog", () => {
  it("lists a viewer's pages and widgets with their specs, and the nav entries that lead to them", () => {
    expect(uiCatalog([goals], "viewer", specs, instance)).toEqual({
      instance: { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "it-IT", timeZone: "UTC" },
      themes: [],
      settings: [],
      pages: [
        {
          plugin: "goals",
          id: "overview",
          title: "goals:pages.overview",
          kind: "spec",
          spec: page("goals:pages.overview"),
        },
      ],
      widgets: [{ plugin: "goals", id: "progress", title: "goals:widgets.progress", size: { w: 4, h: 2 }, spec: kpi }],
      nav: [
        {
          plugin: "goals",
          page: "overview",
          title: "goals:pages.overview",
          icon: "target",
          weight: 60,
          group: "goals:nav.group",
        },
      ],
    });
  });

  it("gives an editor the editor pages and an admin every valid page, plus what was disabled and why", () => {
    expect(uiCatalog([goals], "editor", specs, instance).nav.map((entry) => entry.page)).toEqual([
      "overview",
      "simulator",
    ]);
    const admin = uiCatalog([goals], "admin", specs, instance);
    expect(admin.pages.map((p) => [p.id, p.kind])).toEqual([
      ["overview", "spec"],
      ["simulator", "module"],
      ["audit", "spec"],
    ]);
    expect(admin.pages.find((p) => p.id === "simulator")).toEqual({
      plugin: "goals",
      id: "simulator",
      title: "goals:pages.simulator",
      kind: "module",
      url: "/plugins/goals/1.0.0/ui/simulator.js",
      sdk: "^0.1.0",
      css: "/plugins/goals/1.0.0/ui/pages.css",
    });
    expect(admin.nav.map((entry) => entry.page)).toEqual(["overview", "simulator", "audit"]);
    expect(admin.disabled).toEqual([
      { plugin: "goals", kind: "page", id: "broken", reason: "ui/broken.page.json at blocks: too small" },
      { plugin: "goals", kind: "widget", id: "unread", reason: "the spec was not read" },
    ]);
  });

  it("lists the plugins whose settings the user may see; admins also see a broken schema", () => {
    const schemas = new Map([
      [
        "goals",
        {
          ok: true as const,
          schema: {
            type: "object" as const,
            properties: { a: { type: "string" as const, "x-tansu-role": "editor" as const } },
          },
        },
      ],
      ["notes", { ok: false as const, reason: "bad" }],
    ]);
    const notes = plugin("notes", undefined);
    expect(uiCatalog([goals, notes], "viewer", specs, instance, schemas).settings).toEqual([]);
    expect(uiCatalog([goals, notes], "editor", specs, instance, schemas).settings).toEqual([
      { plugin: "goals", title: "goals:name" },
    ]);
    expect(uiCatalog([goals, notes], "admin", specs, instance, schemas).settings).toEqual([
      { plugin: "goals", title: "goals:name" },
      { plugin: "notes", title: "notes:name" },
    ]);
  });

  it("leaves out disabled plugins and plugins without a ui", () => {
    const off = plugin("off", goals.manifest?.ui, "disabled");
    const bare = plugin("bare", undefined);
    const catalog = uiCatalog([off, bare], "admin", specs, instance);
    expect([catalog.pages, catalog.widgets, catalog.nav, catalog.disabled]).toEqual([[], [], [], []]);
  });

  it("lists every ready theme plugin for every role, with its stylesheet's URL and its modes", () => {
    const theme = (id: string, state: LoadedPlugin["state"] = "ready"): LoadedPlugin => ({
      ...plugin(id, undefined, state),
      manifest: {
        manifest: 1,
        id,
        kind: "theme",
        theme: { css: "theme.css", palette: "palette.json", modes: ["light"] },
      } as PluginManifest,
    });
    const catalog = uiCatalog([theme("harbour"), theme("broken", "disabled"), goals], "viewer", specs, instance);
    expect(catalog.themes).toEqual([
      { id: "harbour", title: "harbour:name", css: "/plugins/harbour/1.0.0/theme.css", modes: ["light"] },
    ]);
  });
});

describe("uiRoutes", () => {
  const app = (role: "viewer" | "admin" | undefined) => {
    const api = new Hono<ApiEnv>().basePath("/api");
    api.use(async (c, next) => {
      c.set("user", role ? { id: 1, username: "someone", role } : undefined);
      return next();
    });
    uiRoutes(api, [goals], specs, instance);
    return api;
  };

  it("answers GET /api/_tansu/ui with the signed-in user's catalog", async () => {
    const response = await app("viewer").request("/api/_tansu/ui");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const viewer = (await response.json()) as UiCatalog;
    expect(viewer.pages).toHaveLength(1);
    expect(viewer.disabled).toBeUndefined();
    expect(((await (await app("admin").request("/api/_tansu/ui")).json()) as UiCatalog).pages).toHaveLength(3);
  });

  it("refuses an anonymous request", async () => {
    expect((await app(undefined).request("/api/_tansu/ui")).status).toBe(401);
  });
});

describe("pluginAssetUrl", () => {
  it("encodes each segment of the path inside the package", () => {
    expect(pluginAssetUrl("goals", "1.0.0-rc.1", "dist/pages/a b.js")).toBe(
      "/plugins/goals/1.0.0-rc.1/dist/pages/a%20b.js",
    );
  });
});
