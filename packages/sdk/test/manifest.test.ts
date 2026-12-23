import { describe, expect, it } from "vitest";
import {
  ContractIdSchema,
  PackagePathSchema,
  PluginIdSchema,
  PluginManifestSchema,
  RESERVED_PLUGIN_IDS,
  referencedPaths,
} from "../src/manifest.ts";

// A synthetic plugin: every field the manifest knows.
export const valid = () => ({
  manifest: 1,
  id: "savings-goals",
  kind: "domain",
  provides: ["goal-progress@1"],
  requires: ["asset-balances@1"],
  optional: ["monthly-income@1", "expenses.ingest@2"],
  runtimes: ["node", "workerd"],
  configSchema: "config.schema.json",
  migrations: "migrations",
  locales: "locales",
  ui: {
    sdk: "^1.0.0",
    css: "dist/pages.css",
    pages: [
      { id: "goals", title: "savings-goals:pages.goals", spec: "ui/goals.page.json" },
      { id: "planner", title: "savings-goals:pages.planner", module: "dist/planner.js", role: "editor" },
    ],
    widgets: [
      {
        id: "progress",
        title: "savings-goals:widgets.progress",
        spec: "ui/progress.widget.json",
        size: { w: 4, h: 2 },
      },
    ],
    nav: [
      { page: "goals", icon: "target", weight: 60 },
      { page: "planner", icon: "calendar", weight: 61, group: "savings-goals:nav.planning" },
    ],
  },
});

const theme = () => ({
  manifest: 1,
  id: "harbour",
  kind: "theme",
  locales: "locales",
  theme: { css: "theme.css", palette: "palette.json", fonts: ["fonts/sans.woff2"], modes: ["light", "dark"] },
});

type Mutate = (m: ReturnType<typeof valid>) => unknown;
const messages = (manifest: unknown) => {
  const result = PluginManifestSchema.safeParse(manifest);
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
};
const broken = (mutate: Mutate) => {
  const m = valid();
  const replaced = mutate(m);
  return messages(replaced ?? m);
};

describe("PluginManifestSchema", () => {
  it("accepts a manifest with every field, and a theme", () => {
    expect(messages(valid())).toEqual([]);
    expect(messages(theme())).toEqual([]);
    expect(messages({ manifest: 1, id: "tiny", kind: "analysis", runtimes: ["node"] })).toEqual([]);
    const both = { provides: ["asset-balances@1"], optional: ["asset-balances@1"] };
    expect(messages({ manifest: 1, id: "sums", kind: "domain", runtimes: ["node"], ...both })).toEqual([]);
  });

  it.each<[string, Mutate, RegExp]>([
    ["manifest version", (m) => ({ ...m, manifest: 2 }), /^manifest:/],
    ["unknown field", (m) => ({ ...m, extra: true }), /extra/],
    ["kind", (m) => ({ ...m, kind: "widget" }), /^kind:/],
    ["missing runtimes", (m) => ({ ...m, runtimes: undefined }), /^runtimes: declare/],
    ["empty runtimes", (m) => ({ ...m, runtimes: [] }), /^runtimes:/],
    ["unknown runtime", (m) => ({ ...m, runtimes: ["deno"] }), /^runtimes\.0:/],
    ["duplicate runtime", (m) => ({ ...m, runtimes: ["node", "node"] }), /^runtimes: no duplicates/],
    ["absolute path", (m) => ({ ...m, configSchema: "/etc/passwd" }), /^configSchema: a relative path/],
    ["escaping path", (m) => ({ ...m, migrations: "../other/migrations" }), /^migrations: a relative path/],
    ["backslash path", (m) => ({ ...m, locales: "locales\\en" }), /^locales: a relative path/],
    ["migrations in a country pack", (m) => ({ ...m, kind: "country-pack" }), /^migrations: only domain/],
    ["theme outside a theme plugin", (m) => ({ ...m, theme: theme().theme }), /^theme: only a theme plugin/],
    ["contract required twice", (m) => ({ ...m, optional: ["asset-balances@1"] }), /^requires: .*again in/],
    ["contract required and provided", (m) => ({ ...m, provides: ["asset-balances@1"] }), /^requires: .*again in/],
    ["duplicate contract", (m) => ({ ...m, provides: ["a@1", "a@1"] }), /^provides: no duplicates/],
    [
      "page with spec and module",
      (m) => {
        m.ui.pages[0] = { ...m.ui.pages[0], module: "x.js" } as never;
      },
      /either spec or module/,
    ],
    [
      "page with neither",
      (m) => {
        m.ui.pages[0] = { id: "goals", title: "savings-goals:x" } as never;
      },
      /either spec or module/,
    ],
    [
      "page id",
      (m) => {
        m.ui.pages[0] = { ...m.ui.pages[0], id: "Goals" } as never;
      },
      /^ui\.pages\.0\.id:/,
    ],
    [
      "duplicate page id",
      (m) => {
        m.ui.pages[1] = { ...m.ui.pages[1], id: "goals" } as never;
      },
      /page id goals is used twice/,
    ],
    [
      "page role",
      (m) => {
        m.ui.pages[0] = { ...m.ui.pages[0], role: "owner" } as never;
      },
      /^ui\.pages\.0\.role:/,
    ],
    [
      "custom page without ui.sdk",
      (m) => {
        delete (m.ui as { sdk?: string }).sdk;
      },
      /^ui\.sdk: a custom page/,
    ],
    [
      "ui.css without a custom page",
      (m) => {
        m.ui.pages[1] = { id: "planner", title: "savings-goals:pages.planner", spec: "ui/planner.page.json" } as never;
      },
      /^ui\.css: ui\.css styles custom pages/,
    ],
    [
      "ui.sdk not a range",
      (m) => {
        m.ui.sdk = "version one";
      },
      /^ui\.sdk: a semver range/,
    ],
    [
      "widget size",
      (m) => {
        m.ui.widgets[0] = { ...m.ui.widgets[0], size: { w: 13, h: 2 } } as never;
      },
      /^ui\.widgets\.0\.size\.w:/,
    ],
    [
      "widget without size",
      (m) => {
        delete (m.ui.widgets[0] as { size?: unknown }).size;
      },
      /^ui\.widgets\.0\.size:/,
    ],
    [
      "nav to a missing page",
      (m) => {
        m.ui.nav[0] = { ...m.ui.nav[0], page: "nowhere" } as never;
      },
      /no page with id nowhere/,
    ],
    [
      "nav weight",
      (m) => {
        m.ui.nav[0] = { ...m.ui.nav[0], weight: 101 } as never;
      },
      /^ui\.nav\.0\.weight:/,
    ],
    [
      "fractional weight",
      (m) => {
        m.ui.nav[0] = { ...m.ui.nav[0], weight: 1.5 } as never;
      },
      /^ui\.nav\.0\.weight:/,
    ],
    [
      "title not an i18n key",
      (m) => {
        m.ui.pages[0] = { ...m.ui.pages[0], title: "Goals" } as never;
      },
      /^ui\.pages\.0\.title: an i18n key/,
    ],
    [
      "title in another namespace",
      (m) => {
        m.ui.pages[0] = { ...m.ui.pages[0], title: "expenses:pages.goals" } as never;
      },
      /start with the plugin id/,
    ],
    [
      "group in another namespace",
      (m) => {
        m.ui.nav[1] = { ...m.ui.nav[1], group: "other:nav.x" } as never;
      },
      /^ui\.nav\.1\.group: i18n keys start/,
    ],
  ])("rejects a bad %s", (_name, mutate, expected) => {
    const found = broken(mutate);
    expect(
      found.some((line) => expected.test(line)),
      found.join("\n"),
    ).toBe(true);
  });

  it("rejects a theme without theme, or with code or tables", () => {
    expect(messages({ ...theme(), theme: undefined })).toContain("theme: a theme plugin declares theme");
    expect(messages({ ...theme(), runtimes: ["node"] })[0]).toMatch(/^runtimes: a theme plugin has no code/);
    expect(messages({ ...theme(), migrations: "migrations" })[0]).toMatch(/^migrations: a theme plugin/);
    expect(messages({ ...theme(), theme: { ...theme().theme, modes: [] } })[0]).toMatch(/^theme\.modes:/);
    expect(messages({ ...theme(), theme: { ...theme().theme, modes: ["sepia"] } })[0]).toMatch(/^theme\.modes\.0:/);
  });
});

describe("PluginIdSchema", () => {
  it("accepts kebab-case ids of 2 to 32 characters", () => {
    for (const id of ["ab", "savings-goals", "yahoo-prices", "x2", "a".repeat(32)])
      expect(PluginIdSchema.safeParse(id).success, id).toBe(true);
  });

  it("rejects malformed ids", () => {
    for (const id of [
      "a",
      "a".repeat(33),
      "Savings",
      "savings_goals",
      "-goals",
      "goals-",
      "goals--x",
      "2goals",
      "go.als",
      "",
    ])
      expect(PluginIdSchema.safeParse(id).success, id).toBe(false);
  });

  it("rejects every reserved id", () => {
    expect(RESERVED_PLUGIN_IDS).toEqual(["tansu", "core", "api", "p", "plugins", "mcp"]);
    for (const id of RESERVED_PLUGIN_IDS) expect(PluginIdSchema.safeParse(id).success, id).toBe(false);
    expect(messages({ ...valid(), id: "core" })).toContain("id: this id is reserved for the core");
  });
});

describe("ContractIdSchema", () => {
  it("accepts name@major, dotted names included", () => {
    for (const id of ["asset-balances@1", "expenses.ingest@1", "income-tax@12", "a.b-c.d@3"])
      expect(ContractIdSchema.safeParse(id).success, id).toBe(true);
  });

  it("rejects malformed contract ids", () => {
    for (const id of [
      "asset-balances",
      "asset-balances@",
      "asset-balances@0",
      "asset-balances@01",
      "asset-balances@1.2",
      "Asset@1",
      "@1",
      "a..b@1",
      "a.@1",
      "asset balances@1",
      "a@1@2",
    ])
      expect(ContractIdSchema.safeParse(id).success, id).toBe(false);
    expect(broken((m) => ({ ...m, requires: ["asset-balances"] }))[0]).toMatch(
      /^requires\.0: a contract id is name@major/,
    );
  });
});

describe("PackagePathSchema", () => {
  it("accepts relative paths and rejects the rest", () => {
    for (const path of ["a", "ui/goals.page.json", "fonts/x.woff2"])
      expect(PackagePathSchema.safeParse(path).success).toBe(true);
    for (const path of ["", "/a", "./a", "a/../b", "..", "a//b", "a/", "C:/x", "a\\b"])
      expect(PackagePathSchema.safeParse(path).success, path).toBe(false);
  });
});

describe("referencedPaths", () => {
  it("lists every file and directory the manifest names", () => {
    const manifest = PluginManifestSchema.parse(valid());
    expect(referencedPaths(manifest)).toEqual([
      { path: "config.schema.json", type: "file", field: "configSchema" },
      { path: "migrations", type: "dir", field: "migrations" },
      { path: "locales", type: "dir", field: "locales" },
      { path: "dist/pages.css", type: "file", field: "ui.css" },
      { path: "ui/goals.page.json", type: "file", field: "ui.pages[0].spec" },
      { path: "dist/planner.js", type: "file", field: "ui.pages[1].module" },
      { path: "ui/progress.widget.json", type: "file", field: "ui.widgets[0].spec" },
    ]);
    expect(referencedPaths(PluginManifestSchema.parse(theme())).map((ref) => ref.path)).toEqual([
      "locales",
      "theme.css",
      "palette.json",
      "fonts/sans.woff2",
    ]);
  });
});
