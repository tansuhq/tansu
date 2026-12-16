import type { ApiEnv, LoadedPlugin } from "@tansuhq/core";
import type { PluginManifest } from "@tansuhq/sdk";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { type UiCatalog, uiCatalog, uiRoutes } from "../src/ui-catalog.ts";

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
  pages: [
    { id: "overview", title: "goals:pages.overview", spec: "ui/overview.page.json" },
    { id: "simulator", title: "goals:pages.simulator", module: "ui/simulator.js", role: "editor" },
    { id: "audit", title: "goals:pages.audit", spec: "ui/audit.page.json", role: "admin" },
  ],
  widgets: [{ id: "progress", title: "goals:widgets.progress", spec: "ui/progress.widget.json", size: { w: 4, h: 2 } }],
  nav: [
    { page: "overview", icon: "target", weight: 60, group: "goals:nav.group" },
    { page: "simulator", icon: "chart-line", weight: 70, group: "goals:nav.group" },
    { page: "audit", icon: "shield", weight: 90 },
  ],
});

describe("uiCatalog", () => {
  it("lists a viewer's pages, widgets and nav entries, dropping what needs a higher role", () => {
    expect(uiCatalog([goals], "viewer")).toEqual({
      pages: [{ plugin: "goals", id: "overview", title: "goals:pages.overview", kind: "spec" }],
      widgets: [{ plugin: "goals", id: "progress", title: "goals:widgets.progress", size: { w: 4, h: 2 } }],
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

  it("gives an editor the editor pages and an admin every page", () => {
    expect(uiCatalog([goals], "editor").nav.map((entry) => entry.page)).toEqual(["overview", "simulator"]);
    expect(uiCatalog([goals], "admin").pages.map((page) => [page.id, page.kind])).toEqual([
      ["overview", "spec"],
      ["simulator", "module"],
      ["audit", "spec"],
    ]);
  });

  it("leaves out disabled plugins and plugins without a ui", () => {
    const off = plugin("off", goals.manifest?.ui, "disabled");
    const bare = plugin("bare", undefined);
    expect(uiCatalog([off, bare], "admin")).toEqual({ pages: [], widgets: [], nav: [] });
  });
});

describe("uiRoutes", () => {
  const app = (role: "viewer" | "admin" | undefined) => {
    const api = new Hono<ApiEnv>().basePath("/api");
    api.use(async (c, next) => {
      c.set("user", role ? { id: 1, username: "someone", role } : undefined);
      return next();
    });
    uiRoutes(api, [goals]);
    return api;
  };

  it("answers GET /api/_tansu/ui with the signed-in user's catalog", async () => {
    const response = await app("viewer").request("/api/_tansu/ui");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(((await response.json()) as UiCatalog).pages).toHaveLength(1);
    expect(((await (await app("admin").request("/api/_tansu/ui")).json()) as UiCatalog).pages).toHaveLength(3);
  });

  it("refuses an anonymous request", async () => {
    expect((await app(undefined).request("/api/_tansu/ui")).status).toBe(401);
  });
});
