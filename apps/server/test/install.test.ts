import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverPlugins } from "@tansuhq/adapter-node";
import { createUser, type PasswordHasher, type Role } from "@tansuhq/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Booted, boot } from "../src/boot.ts";
import { createInstaller, type InstallerOptions, pageCssProblems } from "../src/install.ts";
import {
  findNativeCode,
  MARKER_FILE,
  npmRunner,
  pendingChangeIn,
  readPendingChange,
  restoreTree,
  snapshotTree,
  writePendingChange,
} from "../src/plugin-tree.ts";
import { type FakeRegistry, pluginPackage, startRegistry } from "./registry.ts";

// The install pipeline of ADR 0022 against a stand-in registry, with the
// real npm: every fixture is synthetic, and rule 23 is held here.

const HELLO = "tansu-plugin-hello";
const root = join(import.meta.dirname, "..", "..", "..");
// A theme plugin built from the default theme's files; `css` edits its stylesheet.
const themeFiles = (css: (text: string) => string = (text) => text) => ({
  "theme.css": css(readFileSync(join(root, "themes", "default", "theme.css"), "utf8")),
  "palette.json": readFileSync(join(root, "themes", "default", "palette.json"), "utf8"),
  "locales/en.json": readFileSync(join(root, "themes", "default", "locales", "en.json"), "utf8"),
  "locales/it.json": readFileSync(join(root, "themes", "default", "locales", "it.json"), "utf8"),
});
// A plugin with a custom page and its stylesheet; `css` is the stylesheet's text.
const styled = (id: string, css: string | null) => ({
  pkg: pluginPackage(`tansu-plugin-${id}`, "1.0.0", {
    ui: {
      sdk: "^0.0.0",
      css: "pages/pages.css",
      pages: [{ id: "page", title: `${id}:page`, module: "pages/page.js" }],
    },
  }),
  files: { "pages/page.js": "export default () => null;\n", ...(css === null ? {} : { "pages/pages.css": css }) },
});
const THEME_EXPORTS = { exports: { "./theme.css": "./theme.css" } };
const themeManifest = (id: string) => ({
  id,
  kind: "theme",
  runtimes: undefined,
  locales: "locales",
  theme: { css: "theme.css", palette: "palette.json", modes: ["light", "dark"] },
});
// Each lifecycle script would leave a file in the package if it ran.
const scripts = Object.fromEntries(
  ["preinstall", "install", "postinstall", "prepare"].map((name) => [
    name,
    `node -e "require('fs').writeFileSync('${name}-ran', '')"`,
  ]),
);

let registry: FakeRegistry;
beforeAll(async () => {
  registry = await startRegistry([
    { pkg: pluginPackage(HELLO, "1.0.0", {}, { scripts }) },
    { pkg: pluginPackage(HELLO, "1.1.0", {}, { scripts }) },
    { pkg: pluginPackage("tansu-plugin-native", "1.0.0"), files: { "build/addon.node": "not really a binary" } },
    { pkg: pluginPackage("tansu-plugin-gyp", "1.0.0"), files: { "binding.gyp": "{}" } },
    { pkg: pluginPackage("tansu-plugin-bad", "1.0.0", { kind: "nonsense" }) },
    { pkg: pluginPackage("tansu-plugin-future", "1.0.0", {}, { engines: { tansu: "^9.0.0" } }) },
    { pkg: pluginPackage("tansu-plugin-needy", "1.0.0", { requires: ["greeting@1"] }) },
    // The registry metadata says one thing, the tarball another.
    {
      pkg: pluginPackage("tansu-plugin-liar", "1.0.0", { runtimes: ["workerd"] }),
      metadata: { tansu: { manifest: 1, id: "liar", kind: "analysis", runtimes: ["node"] } },
    },
    { pkg: pluginPackage("@acme/tansu-plugin-scoped", "2.0.0", { id: "scoped" }) },
    styled("tidy", '@layer utilities { [data-tansu-plugin="tidy"] .p-4 { padding: calc(var(--spacing) * 4); } }\n'),
    styled("loud", "body { background: #f00 url(https://example.invalid/b); }\n"),
    styled("bare", null),
    { pkg: pluginPackage("tansu-theme-calm", "1.0.0", themeManifest("calm"), THEME_EXPORTS), files: themeFiles() },
    {
      pkg: pluginPackage("tansu-theme-nosy", "1.0.0", themeManifest("nosy"), THEME_EXPORTS),
      // A selector reads the page; url() would send it out.
      files: themeFiles((css) => `${css}\ninput[value^="a"] { background: url(https://example.invalid/a); }\n`),
    },
  ]);
}, 60_000);
afterAll(() => registry.close());

function setup(overrides: Partial<InstallerOptions> = {}) {
  const dir = overrides.dir ?? join(mkdtempSync(join(tmpdir(), "tansu-install-")), "plugins");
  const backups: string[] = [];
  const calls: { file: string; args: readonly string[]; shell: unknown }[] = [];
  const spy = ((file: string, args: readonly string[], options: { shell: unknown }, callback: never) => {
    calls.push({ file, args, shell: options.shell });
    return execFile(file, args, options as never, callback);
  }) as never;
  const lines: string[] = [];
  const installer = createInstaller({
    dir,
    registry: registry.url,
    npm: npmRunner({ execFile: spy }),
    backup: async () => {
      backups.push("backup");
      return "/backups/x.sqlite";
    },
    coreVersion: "0.4.0",
    contracts: new Set(["greeting@1"]),
    installed: () => [],
    now: () => new Date("2026-01-02T03:04:05Z"),
    log: (line) => lines.push(line),
    ...overrides,
  });
  const dependencies = () => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).dependencies;
  const installedFile = (name: string, path: string) => existsSync(join(dir, "node_modules", name, path));
  // The change is confirmed, as the supervisor does once the server is ready.
  const confirm = () => pendingChangeIn(dir, npmRunner()).clear();
  return { dir, installer, backups, calls, lines, dependencies, installedFile, confirm };
}

describe("the install pipeline", () => {
  it("installs the exact version without running any lifecycle script", async () => {
    const env = setup();
    const outcome = await env.installer.install(HELLO, "^1.0.0");
    expect(outcome).toEqual({ ok: true, package: HELLO, version: "1.1.0", pluginId: "hello" });
    expect(env.dependencies()).toEqual({ [HELLO]: "1.1.0" });
    for (const name of Object.keys(scripts)) expect(env.installedFile(HELLO, `${name}-ran`), name).toBe(false);
    expect(env.backups).toEqual(["backup"]);
    expect(readPendingChange(env.dir)).toEqual({
      package: HELLO,
      version: "1.1.0",
      at: "2026-01-02T03:04:05.000Z",
      rolledBack: false,
    });
    expect(discoverPlugins({ installedDir: env.dir }).map((p) => p.packageJson.name)).toEqual([HELLO]);
  }, 30_000);

  it("calls npm through execFile, without a shell, with the exact version and scripts off", async () => {
    const env = setup();
    await env.installer.install(HELLO, "latest");
    expect(env.calls).toHaveLength(1);
    const [call] = env.calls;
    expect(call?.file).toBe("npm");
    expect(call?.shell).toBe(false);
    expect(call?.args).toEqual([
      "install",
      "--prefix",
      env.dir,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--cache",
      join(env.dir, ".npm-cache"),
      "--registry",
      registry.url,
      "--save-exact",
      `${HELLO}@1.1.0`,
    ]);
  }, 30_000);

  it("installs a scoped package", async () => {
    const env = setup();
    expect(await env.installer.install("@acme/tansu-plugin-scoped", "2.0.0")).toMatchObject({ ok: true });
    expect(registry.requests).toContain("/@acme/tansu-plugin-scoped");
  }, 30_000);

  it("rejects a bad manifest or an engines mismatch before anything is installed", async () => {
    const env = setup();
    const bad = await env.installer.install("tansu-plugin-bad", "1.0.0");
    expect(bad).toMatchObject({ ok: false, status: 422, code: "plugin_rejected" });
    expect(!bad.ok && bad.message).toMatch(/^invalid manifest: tansu\.kind: /);
    expect(await env.installer.install("tansu-plugin-future", "1.0.0")).toEqual({
      ok: false,
      status: 422,
      code: "plugin_rejected",
      message: "engines.tansu ^9.0.0 excludes this core (0.4.0)",
    });
    expect(await env.installer.install("tansu-plugin-needy", "1.0.0")).toMatchObject({
      message: "requires greeting@1, which no installed plugin provides",
    });
    expect(env.calls).toEqual([]);
    expect(existsSync(env.dir)).toBe(false);
    expect(registry.requests.some((path) => path.includes("tarballs/tansu-plugin-bad"))).toBe(false);
  });

  it("rejects native code and restores the previous node_modules", async () => {
    const first = setup();
    await first.installer.install(HELLO, "1.0.0");
    // Restarted and confirmed: a new installer over the same tree.
    first.confirm();
    const env = setup({ dir: first.dir });
    for (const [name, found] of [
      ["tansu-plugin-native", "node_modules/tansu-plugin-native/build/addon.node"],
      ["tansu-plugin-gyp", "node_modules/tansu-plugin-gyp/binding.gyp"],
    ]) {
      expect(await env.installer.install(name, "1.0.0")).toEqual({
        ok: false,
        status: 422,
        code: "native_code",
        message: `${name}@1.0.0 brings native code: ${found}`,
      });
      expect(env.dependencies()).toEqual({ [HELLO]: "1.0.0" });
      expect(existsSync(join(env.dir, "node_modules", name ?? ""))).toBe(false);
      expect(env.installedFile(HELLO, "package.json")).toBe(true);
    }
    expect(env.calls.map((call) => call.args[0])).toEqual(["install", "ci", "install", "ci"]);
    expect(env.calls[1]?.args).toContain("--offline");
    expect(env.backups).toEqual([]);
    expect(readPendingChange(env.dir)).toBeNull();
  }, 60_000);

  it("runs tansu theme check on a theme and refuses one that fails, with the check's messages", async () => {
    const env = setup();
    expect(await env.installer.install("tansu-theme-calm", "1.0.0")).toMatchObject({ ok: true, pluginId: "calm" });
    env.confirm();
    const next = setup({ dir: env.dir });
    const refused = await next.installer.install("tansu-theme-nosy", "1.0.0");
    expect(refused).toMatchObject({ ok: false, status: 422, code: "theme_rejected" });
    expect((refused as { message: string }).message).toMatch(
      /^tansu-theme-nosy@1\.0\.0 fails tansu theme check: theme\.css: selector input\[value\^="a"\] is not allowed/,
    );
    expect(next.dependencies()).toEqual({ "tansu-theme-calm": "1.0.0" });
    expect(existsSync(join(next.dir, "node_modules", "tansu-theme-nosy"))).toBe(false);
    expect(next.backups).toEqual([]);
    expect(readPendingChange(next.dir)).toBeNull();
  }, 60_000);

  it("checks a custom page's ui.css and refuses one outside the plugin's scope, or missing", async () => {
    const env = setup();
    expect(await env.installer.install("tansu-plugin-tidy", "1.0.0")).toMatchObject({ ok: true, pluginId: "tidy" });
    env.confirm();
    const next = setup({ dir: env.dir });
    const loud = await next.installer.install("tansu-plugin-loud", "1.0.0");
    expect(loud).toMatchObject({ ok: false, status: 422, code: "page_css_rejected" });
    expect((loud as { message: string }).message).toMatch(
      /^tansu-plugin-loud@1\.0\.0 has a ui\.css the shell refuses: pages\/pages\.css: /,
    );
    expect((loud as { message: string }).message).toMatch(/url\(\)/);
    expect(await next.installer.install("tansu-plugin-bare", "1.0.0")).toMatchObject({
      code: "page_css_rejected",
      message: "tansu-plugin-bare@1.0.0 has a ui.css the shell refuses: pages/pages.css: not found in the package",
    });
    expect(next.dependencies()).toEqual({ "tansu-plugin-tidy": "1.0.0" });
    expect(next.backups).toEqual([]);
    expect(readPendingChange(next.dir)).toBeNull();
  }, 60_000);

  it("names the stylesheet in each problem, and finds none without a ui.css", () => {
    const dir = mkdtempSync(join(tmpdir(), "tansu-page-css-"));
    writeFileSync(join(dir, "a.css"), "a{color:red} b{color:red}");
    const manifest = { tansu: { ui: { css: "a.css" } } };
    expect(pageCssProblems(dir, manifest, "x").every((problem) => problem.startsWith("a.css: "))).toBe(true);
    expect(pageCssProblems(dir, { tansu: {} }, "x")).toEqual([]);
    expect(pageCssProblems(dir, null, "x")).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("rolls back when the tarball does not match the registry metadata", async () => {
    const env = setup();
    expect(await env.installer.install("tansu-plugin-liar", "1.0.0")).toMatchObject({
      status: 422,
      code: "plugin_rejected",
    });
    expect(existsSync(join(env.dir, "node_modules"))).toBe(false);
    expect(existsSync(join(env.dir, "package.json"))).toBe(false);
  }, 30_000);

  it("validates the request and answers for unknown packages and versions", async () => {
    const env = setup();
    expect(await env.installer.install("https://evil.example/x.tgz", "file:x")).toMatchObject({
      status: 422,
      code: "validation",
      fields: { name: "invalid", version: "invalid" },
    });
    expect(await env.installer.install(42, undefined)).toMatchObject({ fields: { name: "invalid" } });
    expect(await env.installer.install("tansu-plugin-nobody", "1.0.0")).toMatchObject({
      status: 404,
      code: "not_found",
    });
    expect(await env.installer.install(HELLO, "^7")).toMatchObject({ status: 404, code: "version_not_found" });
    expect(env.calls).toEqual([]);
  });

  it("refuses a second change until the restart", async () => {
    const env = setup();
    let release = () => {};
    const slow = createInstaller({
      dir: env.dir,
      registry: registry.url,
      npm: () => new Promise<void>((resolve) => (release = resolve)),
      backup: async () => "",
      coreVersion: "0.4.0",
      contracts: new Set(),
      installed: () => [],
      log: () => {},
    });
    const first = slow.install(HELLO, "1.0.0");
    await vi.waitFor(() => expect(existsSync(join(env.dir, ".previous"))).toBe(true));
    expect(await slow.install(HELLO, "1.0.0")).toMatchObject({ status: 409, code: "change_pending" });
    release();
    // npm did nothing, so the installed package cannot be read back.
    expect(await first).toMatchObject({ status: 422 });
    writePendingChange(env.dir, { package: HELLO, version: "1.0.0", at: "x", rolledBack: false });
    expect(await env.installer.install(HELLO, "1.0.0")).toMatchObject({ status: 409 });
  });

  it("reports an unreachable or confused registry", async () => {
    const down = setup({ fetch: async () => Promise.reject(new Error("ECONNREFUSED")) });
    expect(await down.installer.install(HELLO, "1.0.0")).toMatchObject({ status: 502, code: "registry_unreachable" });
    expect(down.lines.join("\n")).toContain("ECONNREFUSED");
    const odd = setup({ fetch: async () => new Response(JSON.stringify({ name: "other" })) });
    expect(await odd.installer.install(HELLO, "1.0.0")).toMatchObject({ status: 502, code: "registry_error" });
    const broken = setup({ fetch: async () => new Response("<html>", { status: 500 }) });
    expect(await broken.installer.install(HELLO, "1.0.0")).toMatchObject({ code: "registry_error" });
    const notPackage = setup({
      fetch: async () =>
        new Response(JSON.stringify({ name: HELLO, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": "x" } })),
    });
    expect(await notPackage.installer.install(HELLO, "latest")).toMatchObject({
      message: "the registry metadata is not a package",
    });
  });

  it("rolls back when npm fails or the backup fails", async () => {
    const failing = setup({
      npm: async (args) => {
        if (args[0] === "install") throw new Error("npm install failed: E404");
      },
    });
    expect(await failing.installer.install(HELLO, "1.0.0")).toMatchObject({ status: 502, code: "install_failed" });
    expect(failing.lines.join("\n")).toContain("E404");
    const noBackup = setup({
      backup: async () => {
        throw new Error("disk full");
      },
    });
    expect(await noBackup.installer.install(HELLO, "1.0.0")).toMatchObject({ status: 500, code: "backup_failed" });
    expect(existsSync(join(noBackup.dir, "node_modules"))).toBe(false);
    expect(readPendingChange(noBackup.dir)).toBeNull();
    const unrestorable = setup({
      npm: async () => {
        throw new Error("npm broke");
      },
    });
    mkdirSync(unrestorable.dir, { recursive: true });
    writeFileSync(join(unrestorable.dir, "package-lock.json"), "{}");
    expect(await unrestorable.installer.install(HELLO, "1.0.0")).toMatchObject({
      status: 500,
      code: "rollback_failed",
    });
  }, 30_000);
});

type Callback = (error: Error | null, stdout: string, stderr: string | undefined) => void;

describe("the dry run", () => {
  it("describes a version that can be installed, with its requires satisfied, and installs nothing", async () => {
    const env = setup({
      installed: () => [{ packageName: "@tansuhq/plugin-greeting", pluginId: "greeting", provides: ["greeting@1"] }],
      versions: () => new Map([["tansu-plugin-needy", "0.9.0"]]),
    });
    expect(await env.installer.check("tansu-plugin-needy", "latest")).toEqual({
      ok: true,
      package: "tansu-plugin-needy",
      version: "1.0.0",
      installed: "0.9.0",
      installable: true,
      reason: null,
      plugin: {
        pluginId: "needy",
        kind: "analysis",
        engines: ">=0.0.0",
        enginesSatisfied: true,
        provides: [],
        requires: [{ contract: "greeting@1", satisfied: true }],
      },
    });
    expect(env.calls).toEqual([]);
    expect(existsSync(env.dir)).toBe(false);
  });

  it("reports a missing requires, a wrong engines range and a bad manifest as not installable", async () => {
    const env = setup();
    expect(await env.installer.check("tansu-plugin-needy", "1.0.0")).toMatchObject({
      installable: false,
      reason: "requires greeting@1, which no installed plugin provides",
      installed: null,
      plugin: { requires: [{ contract: "greeting@1", satisfied: false }] },
    });
    expect(await env.installer.check("tansu-plugin-future", undefined)).toMatchObject({
      installable: false,
      reason: expect.stringMatching(/^engines\.tansu \^9\.0\.0 excludes this core/),
      plugin: { engines: "^9.0.0", enginesSatisfied: false },
    });
    expect(await env.installer.check("tansu-plugin-bad", "1.0.0")).toMatchObject({
      installable: false,
      reason: expect.stringMatching(/^invalid manifest/),
      plugin: null,
    });
  });

  it("refuses what install refuses before the registry, and reports the registry's answers", async () => {
    const env = setup();
    expect(await env.installer.check("../x", "1.0.0")).toMatchObject({ status: 422, fields: { name: "invalid" } });
    expect(await env.installer.check("tansu-plugin-nobody", "1.0.0")).toMatchObject({ status: 404 });
    expect(await env.installer.check(HELLO, "^7")).toMatchObject({ status: 404, code: "version_not_found" });
    const notPackage = setup({
      fetch: async () =>
        new Response(JSON.stringify({ name: HELLO, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": "x" } })),
    });
    expect(await notPackage.installer.check(HELLO, "latest")).toMatchObject({
      installable: false,
      reason: "the registry metadata is not a package",
      plugin: null,
    });
    const down = setup({ fetch: async () => Promise.reject(new Error("ECONNREFUSED")) });
    expect(await down.installer.check(HELLO, "1.0.0")).toMatchObject({ status: 502 });
  });

  it("works while a change waits for the restart", async () => {
    const env = setup();
    mkdirSync(env.dir, { recursive: true });
    writePendingChange(env.dir, { package: HELLO, version: "1.0.0", at: "x", rolledBack: false });
    expect(await env.installer.check(HELLO, "1.0.0")).toMatchObject({ ok: true, installable: true });
  });
});

describe("uninstall", () => {
  function installed(overrides: Partial<InstallerOptions> = {}) {
    const env = setup(overrides);
    mkdirSync(env.dir, { recursive: true });
    writeFileSync(join(env.dir, "package.json"), JSON.stringify({ dependencies: { [HELLO]: "1.0.0" } }));
    return env;
  }

  it("rolls back when npm fails or the backup fails, and leaves no marker", async () => {
    const npmFails = installed({
      npm: async (args) => {
        if (args[0] === "uninstall") throw new Error("npm uninstall failed: EACCES");
      },
    });
    expect(await npmFails.installer.uninstall(HELLO)).toMatchObject({ status: 502, code: "uninstall_failed" });
    expect(npmFails.dependencies()).toEqual({ [HELLO]: "1.0.0" });
    expect(readPendingChange(npmFails.dir)).toBeNull();

    const backupFails = installed({
      npm: async () => {},
      backup: async () => {
        throw new Error("disk full");
      },
    });
    expect(await backupFails.installer.uninstall(HELLO)).toMatchObject({ status: 500, code: "backup_failed" });
    expect(readPendingChange(backupFails.dir)).toBeNull();

    const stuck = installed({
      npm: async (args) => {
        if (args[0] !== "ci") throw new Error("npm uninstall failed");
        throw new Error("npm ci failed");
      },
    });
    writeFileSync(join(stuck.dir, "package-lock.json"), "{}");
    expect(await stuck.installer.uninstall(HELLO)).toMatchObject({ status: 500, code: "rollback_failed" });
  });

  it("refuses while another change waits, and once it succeeded until the restart", async () => {
    const env = installed({ npm: async () => {} });
    writePendingChange(env.dir, { package: HELLO, version: "1.0.0", at: "x", rolledBack: false });
    expect(await env.installer.uninstall(HELLO)).toMatchObject({ status: 409, code: "change_pending" });
    env.confirm();
    expect(await env.installer.uninstall(HELLO)).toMatchObject({ ok: true, package: HELLO, version: "1.0.0" });
    expect(readPendingChange(env.dir)).toMatchObject({ package: HELLO, action: "uninstall" });
    env.confirm();
    expect(await env.installer.uninstall(HELLO)).toMatchObject({ status: 409 });
  });

  it("reads a malformed or missing package.json as nothing installed", async () => {
    const env = setup();
    expect(await env.installer.uninstall(HELLO)).toMatchObject({ status: 404, code: "not_installed" });
    mkdirSync(env.dir, { recursive: true });
    writeFileSync(join(env.dir, "package.json"), JSON.stringify({ dependencies: "nope" }));
    expect(await env.installer.uninstall(HELLO)).toMatchObject({ status: 404 });
  });
});

describe("the plugin tree", () => {
  const fresh = () => mkdtempSync(join(tmpdir(), "tansu-tree-"));

  it("runs npm with execFile and no shell, and reports npm's last lines on failure", async () => {
    const seen: unknown[] = [];
    const ok = npmRunner({
      command: "/usr/bin/npm",
      execFile: ((file: string, args: readonly string[], options: { shell: unknown }, callback: Callback) => {
        seen.push(file, args, options.shell);
        callback(null, "", "");
      }) as never,
    });
    await ok(["ci"]);
    expect(seen).toEqual(["/usr/bin/npm", ["ci"], false]);
    const failing = npmRunner({
      execFile: ((_f: string, _a: unknown, _o: unknown, callback: Callback) =>
        callback(new Error("exit 1"), "", "a\nb\nc\nd\ne\nnpm error 404\n")) as never,
    });
    await expect(failing(["install", "x"])).rejects.toThrow("npm install failed: b\nc\nd\ne\nnpm error 404");
    const silent = npmRunner({
      execFile: ((_f: string, _a: unknown, _o: unknown, callback: Callback) =>
        callback(new Error("exit 1"), "", undefined)) as never,
    });
    await expect(silent(["ci"])).rejects.toThrow(/^npm ci failed$/);
  });

  it("finds .node files, binding.gyp and gypfile packages, without following links", () => {
    const dir = fresh();
    expect(findNativeCode(dir)).toBeNull();
    const pkg = join(dir, "node_modules", "a");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "a" }));
    writeFileSync(join(pkg, "broken.json"), "{");
    expect(findNativeCode(dir)).toBeNull();
    writeFileSync(join(pkg, "package.json"), "not json");
    expect(findNativeCode(dir)).toBeNull();
    const outside = fresh();
    writeFileSync(join(outside, "x.node"), "");
    symlinkSync(outside, join(pkg, "linked"));
    expect(findNativeCode(dir)).toBeNull();
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "a", gypfile: true }));
    expect(findNativeCode(dir)).toBe(join("node_modules", "a", "package.json"));
  });

  it("restores a snapshot with no lockfile by removing node_modules, and needs a snapshot", async () => {
    const dir = fresh();
    await expect(restoreTree(dir, async () => {})).rejects.toThrow("no snapshot to restore");
    snapshotTree(dir);
    mkdirSync(join(dir, "node_modules", "x"), { recursive: true });
    writeFileSync(join(dir, "package.json"), "{}");
    const npm = vi.fn(async () => {});
    await restoreTree(dir, npm);
    expect(npm).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    expect(existsSync(join(dir, "package.json"))).toBe(false);
  });

  it("reads only a well-formed marker, and rolls back for the supervisor", async () => {
    const dir = fresh();
    expect(readPendingChange(dir)).toBeNull();
    writeFileSync(join(dir, MARKER_FILE), JSON.stringify({ package: "x" }));
    expect(readPendingChange(dir)).toBeNull();
    writePendingChange(dir, { package: "x", version: "1.0.0", at: "t", rolledBack: false });
    snapshotTree(dir);
    const change = pendingChangeIn(dir, async () => {});
    expect(change.read()).toMatchObject({ package: "x", rolledBack: false });
    await change.rollback();
    expect(change.read()).toMatchObject({ package: "x", rolledBack: true });
    change.clear();
    expect(change.read()).toBeNull();
    snapshotTree(dir);
    await change.rollback();
    expect(change.read()).toBeNull();
  });
});

describe("POST /api/_tansu/plugins/install", () => {
  const hasher: PasswordHasher = {
    hash: async (password) => `plain:${password}`,
    verify: async (password, encoded) => encoded === `plain:${password}`,
  };
  const booted: Booted[] = [];
  afterAll(async () => {
    for (const server of booted) await server.close();
  });

  async function start() {
    const base = mkdtempSync(join(tmpdir(), "tansu-install-boot-"));
    const webRoot = join(base, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
    const restart = vi.fn();
    const server = await boot({
      dataDir: join(base, "data"),
      webRoot,
      hasher,
      log: () => {},
      npmRegistry: registry.url,
      restart,
    });
    booted.push(server);
    const session = async (role: Role) => {
      await createUser(server.database.db, hasher, { username: role, password: "fifteen characters", role });
      const response = await server.app.request("/api/_tansu/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: role, password: "fifteen characters" }),
      });
      return { Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "", "Content-Type": "application/json" };
    };
    const post = (headers: Record<string, string>, body: unknown) =>
      server.app.request("/api/_tansu/plugins/install", { method: "POST", headers, body: JSON.stringify(body) });
    return { server, restart, session, post, dataDir: join(base, "data") };
  }

  it("is for admins only", async () => {
    const { post, session } = await start();
    expect((await post({ "Content-Type": "application/json" }, { name: HELLO })).status).toBe(401);
    expect((await post(await session("editor"), { name: HELLO })).status).toBe(403);
  });

  it("installs, backs the database up, answers 202 and asks for a restart", async () => {
    const { post, session, restart, dataDir } = await start();
    const admin = await session("admin");
    const response = await post(admin, { name: HELLO, version: "1.0.0" });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ package: HELLO, version: "1.0.0", pluginId: "hello", restarting: true });
    await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());
    expect(readPendingChange(join(dataDir, "plugins"))).toMatchObject({ package: HELLO, version: "1.0.0" });
    expect(existsSync(join(dataDir, "backups"))).toBe(true);
    const again = await post(admin, { name: HELLO });
    expect(again.status).toBe(409);
  }, 30_000);

  it("runs the dry run and lists the loaded plugins, for admins only", async () => {
    const { server, session } = await start();
    const admin = await session("admin");
    const check = (headers: Record<string, string>, body: unknown) =>
      server.app.request("/api/_tansu/plugins/install/check", { method: "POST", headers, body: JSON.stringify(body) });
    expect((await check(await session("editor"), { name: HELLO })).status).toBe(403);
    const response = await check(admin, { name: HELLO });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      package: HELLO,
      version: "1.1.0",
      installable: true,
      installed: null,
    });
    const refused = await check(admin, "not an object");
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { code: "validation", fields: { name: "invalid" } } });
    const plugins = await server.app.request("/api/_tansu/plugins", { headers: admin });
    expect(plugins.status).toBe(200);
    expect(await plugins.json()).toEqual({ plugins: [] });
  });

  it("answers a rejected request with the error and its fields", async () => {
    const { post, session, restart } = await start();
    const admin = await session("admin");
    const invalid = await post(admin, { name: "../x" });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toEqual({
      error: {
        code: "validation",
        message: "name a registry package and a version, range or tag",
        fields: { name: "invalid" },
      },
    });
    expect((await post(admin, "not an object")).status).toBe(422);
    const rejected = await post(admin, { name: "tansu-plugin-future" });
    expect(await rejected.json()).toEqual({
      error: {
        code: "plugin_rejected",
        message: expect.stringMatching(/^engines\.tansu \^9\.0\.0 excludes this core/),
      },
    });
    expect(restart).not.toHaveBeenCalled();
  });
});
