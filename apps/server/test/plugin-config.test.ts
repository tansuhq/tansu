import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineContract } from "@tansuhq/contracts";
import { createUser, type PasswordHasher, type Role, readPluginConfig } from "@tansuhq/core";
import type { ConfigSchema } from "@tansuhq/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Booted, boot } from "../src/boot.ts";
import { effectiveConfig, visibleInvalid } from "../src/plugin-config.ts";
import type { UiCatalog } from "../src/ui-catalog.ts";

// Plugin settings end to end (M1-22): a fixture plugin with a
// config.schema.json, booted with the real server.

const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};

type Fixture = {
  pkg?: Record<string, unknown>;
  manifest?: Record<string, unknown>;
  entry?: string;
  files?: Record<string, string>;
};

function writePlugin(dir: string, id: string, fixture: Fixture = {}) {
  mkdirSync(dir, { recursive: true });
  const pkg = {
    name: `tansu-plugin-${id}`,
    version: "1.0.0",
    type: "module",
    exports: { ".": "./index.js" },
    keywords: ["tansu-plugin"],
    engines: { tansu: ">=0.0.0" },
    tansu: { manifest: 1, id, kind: "domain", runtimes: ["node"], ...fixture.manifest },
    ...fixture.pkg,
  };
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  writeFileSync(join(dir, "index.js"), fixture.entry ?? "export default { setup() {} };\n");
  for (const [path, content] of Object.entries(fixture.files ?? {})) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function layout() {
  const base = mkdtempSync(join(tmpdir(), "tansu-plugins-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const dataDir = join(base, "data");
  const standardDir = join(base, "standard");
  const installed: Record<string, string> = {};
  return {
    webRoot,
    dataDir,
    standard: (id: string, fixture?: Fixture) => writePlugin(join(standardDir, id), id, fixture),
    installed: (id: string, fixture?: Fixture) => {
      installed[`tansu-plugin-${id}`] = "1.0.0";
      writePlugin(join(dataDir, "plugins", "node_modules", `tansu-plugin-${id}`), id, fixture);
      mkdirSync(join(dataDir, "plugins"), { recursive: true });
      writeFileSync(join(dataDir, "plugins", "package.json"), JSON.stringify({ dependencies: installed }));
    },
    boot: (
      options: { setupTimeoutMs?: number; log?: (line: string) => void; logLevel?: "debug" | "info" | "warn" } = {},
    ) =>
      boot({ dataDir, webRoot, hasher, standardPluginsDir: standardDir, log: () => {}, contracts, ...options }).then(
        (server) => {
          booted.push(server);
          return server;
        },
      ),
  };
}

// Synthetic contracts for the resolution tests.
const contracts = new Map(
  [
    defineContract({
      id: "tally@1",
      kind: "query",
      cardinality: "single",
      methods: { total: { input: z.object({ month: z.string() }), output: z.number().int() } },
    }),
    defineContract({
      id: "parts@1",
      kind: "query",
      cardinality: "multi",
      methods: { list: { input: z.object({}), output: z.array(z.string()) } },
    }),
  ].map((c) => [c.id, c]),
);

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
  delete (globalThis as { seen?: unknown }).seen;
});

async function session(server: Booted, role: Role) {
  await createUser(server.database.db, hasher, { username: role, password: "fifteen characters", role });
  return signIn(server, role);
}

async function signIn(server: Booted, role: Role) {
  const response = await server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: role, password: "fifteen characters" }),
  });
  return { Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}

const SCHEMA = JSON.stringify({
  type: "object",
  additionalProperties: false,
  required: ["target"],
  properties: {
    target: { type: "integer", minimum: 0, "x-tansu-widget": "money" },
    mode: { type: "string", enum: ["fast", "slow"], "x-tansu-role": "viewer" },
  },
});

// Records api.config at setup and at each config.changed.
const WATCHER = `export default {
  setup(api) {
    globalThis.seen = [api.config];
    api.on("config.changed", ({ config }) => {
      globalThis.seen.push(config);
      if (config.target === 13) throw new Error("unlucky");
    });
    api.routes((app) => app.get("/config", (c) => c.json(api.config)));
  },
};
`;

const seen = () => (globalThis as { seen?: unknown[] }).seen;

async function withWatcher(
  files: Record<string, string> = { "config.schema.json": SCHEMA },
  log?: (l: string) => void,
) {
  const l = layout();
  l.standard("watcher", { manifest: { configSchema: "config.schema.json" }, entry: WATCHER, files });
  return l.boot(log ? { log } : {});
}

const put = (server: Booted, cookie: Record<string, string>, body: unknown) =>
  server.app.request("/api/_tansu/plugins/watcher/config", {
    method: "PUT",
    headers: { ...cookie, "Content-Type": "application/json", Origin: "http://localhost" },
    body: JSON.stringify(body),
  });

// A plugin that is careless with its secret: it logs it and throws it.
const LEAKY = `export default {
  setup(api) {
    globalThis.seen = [api.config];
    api.logger.info("starting", { key: api.config.apiKey ?? null });
    api.on("config.changed", ({ config }) => {
      globalThis.seen.push(config);
      api.logger.warn("new key", { key: config.apiKey ?? null });
      if (config.apiKey) throw new Error("rejected key " + config.apiKey);
    });
  },
};
`;
const SECRET_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    target: { type: "integer", minimum: 0 },
    apiKey: { type: "string", minLength: 8, "x-tansu-secret": true, "x-tansu-widget": "password" },
  },
});

describe("plugin secrets", () => {
  const KEY = 'sk-"live"-0123456789';
  const OTHER = "sk-other-9876543210";

  it("are written, kept, cleared and never read back or logged", async () => {
    const lines: string[] = [];
    const l = layout();
    l.standard("watcher", {
      manifest: { configSchema: "config.schema.json" },
      entry: LEAKY,
      files: { "config.schema.json": SECRET_SCHEMA },
    });
    const server = await l.boot({ log: (line) => lines.push(line) });
    const admin = await session(server, "admin");

    const saved = await put(server, admin, { target: 5, apiKey: KEY });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ config: { target: 5 }, secrets: { apiKey: true }, invalid: {} });
    expect(seen()?.at(-1)).toEqual({ target: 5, apiKey: KEY });
    const read = await (await server.app.request("/api/_tansu/plugins/watcher/config", { headers: admin })).json();
    expect(read).toMatchObject({ config: { target: 5 }, secrets: { apiKey: true } });
    expect(JSON.stringify(read)).not.toContain("0123456789");

    // A save without the field keeps it; a refused save logs nothing of either key.
    expect(await (await put(server, admin, { target: 6 })).json()).toEqual({
      config: { target: 6 },
      secrets: { apiKey: true },
      invalid: {},
    });
    expect(seen()?.at(-1)).toEqual({ target: 6, apiKey: KEY });
    const refused = await put(server, admin, { target: -1, apiKey: OTHER });
    expect(await refused.json()).toMatchObject({
      error: { code: "validation", fields: { target: "validation.tooSmall" } },
    });
    const short = await put(server, admin, { target: 1, apiKey: "short" });
    expect(await short.json()).toMatchObject({ error: { fields: { apiKey: "validation.tooShort" } } });

    // null clears it.
    expect(await (await put(server, admin, { target: 6, apiKey: null })).json()).toEqual({
      config: { target: 6 },
      secrets: { apiKey: false },
      invalid: {},
    });
    expect(seen()?.at(-1)).toEqual({ target: 6 });
    await put(server, admin, { target: 7, apiKey: OTHER });
    await server.close();
    booted.splice(booted.indexOf(server), 1);

    // The next boot hides the stored key before the plugin's setup logs it.
    await l.boot({ log: (line) => lines.push(line) });
    const all = lines.join("\n");
    for (const value of [KEY, JSON.stringify(KEY).slice(1, -1), "0123456789", OTHER]) expect(all).not.toContain(value);
    expect(lines.filter((line) => line.includes("[secret]")).length).toBeGreaterThanOrEqual(4);
    expect(all).toContain("config.changed listener failed");
  });
});

describe("plugin settings", () => {
  it("start empty, save for an admin, reach api.config and fire config.changed once, with no restart", async () => {
    const server = await withWatcher();
    const admin = await session(server, "admin");
    expect(seen()).toEqual([{}]);
    const before = await server.app.request("/api/_tansu/plugins/watcher/config", { headers: admin });
    expect((await before.json()) as Record<string, unknown>).toMatchObject({
      config: {},
      schema: { properties: { target: {}, mode: {} } },
    });

    const saved = await put(server, admin, { target: 1200, mode: "slow" });
    expect(saved.status).toBe(200);
    expect(seen()).toEqual([{}, { target: 1200, mode: "slow" }]);
    const live = await server.app.request("/api/p/watcher/config", { headers: admin });
    expect(await live.json()).toEqual({ target: 1200, mode: "slow" });
    const after = await server.app.request("/api/_tansu/plugins/watcher/config", { headers: admin });
    expect(((await after.json()) as { config: unknown }).config).toEqual({ target: 1200, mode: "slow" });
  });

  it("answer 422 with field errors, and store nothing", async () => {
    const server = await withWatcher();
    const admin = await session(server, "admin");
    const response = await put(server, admin, { mode: "medium", extra: true });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: {
        code: "validation",
        message: "some settings are not valid",
        fields: { target: "validation.required", mode: "validation.choice", extra: "validation.unknown" },
      },
    });
    expect(seen()).toEqual([{}]);
    expect((await put(server, admin, "not json")).status).toBe(422);
  });

  it("show each role only its fields, and let an editor save those it sees", async () => {
    const server = await withWatcher();
    const admin = await session(server, "admin");
    await put(server, admin, { target: 5, mode: "fast" });
    const viewer = await session(server, "viewer");
    const read = await server.app.request("/api/_tansu/plugins/watcher/config", { headers: viewer });
    expect(await read.json()).toEqual({
      schema: {
        type: "object",
        additionalProperties: false,
        required: [],
        properties: { mode: { type: "string", enum: ["fast", "slow"], "x-tansu-role": "viewer" } },
      },
      config: { mode: "fast" },
      secrets: {},
      invalid: {},
    });
    expect((await put(server, viewer, { mode: "slow" })).status).toBe(403);
    const editor = await session(server, "editor");
    // The editor sees mode only: target is the admin's, and stays as stored.
    const refused = await put(server, editor, { target: 1, mode: "slow" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: "forbidden", fields: ["target"] } });
    const saved = await put(server, editor, { mode: "slow" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ config: { mode: "slow" }, secrets: {}, invalid: {} });
    expect(seen()?.at(-1)).toEqual({ target: 5, mode: "slow" });
    const invalid = await put(server, editor, { mode: "never" });
    expect(await invalid.json()).toMatchObject({
      error: { code: "validation", fields: { mode: "validation.choice" } },
    });
    expect((await server.app.request("/api/_tansu/plugins/watcher/config")).status).toBe(401);
  });

  it("load the stored settings at the next boot", async () => {
    const l = layout();
    l.standard("watcher", {
      manifest: { configSchema: "config.schema.json" },
      entry: WATCHER,
      files: { "config.schema.json": SCHEMA },
    });
    const first = await l.boot();
    await put(first, await session(first, "admin"), { target: 7 });
    await first.close();
    booted.splice(booted.indexOf(first), 1);
    await l.boot();
    expect(seen()).toEqual([{ target: 7 }]);
  });

  it("read as defaults after an upgrade renames, retypes and removes fields, until a save", async () => {
    const l = layout();
    const v1 = {
      manifest: { configSchema: "config.schema.json" },
      entry: WATCHER,
      files: { "config.schema.json": SCHEMA },
    };
    l.standard("watcher", v1);
    const first = await l.boot();
    expect((await put(first, await session(first, "admin"), { target: 7, mode: "fast" })).status).toBe(200);
    await first.close();
    booted.splice(booted.indexOf(first), 1);
    // The upgrade: target becomes a choice, mode is renamed speed, and both have defaults.
    l.standard("watcher", {
      ...v1,
      files: {
        "config.schema.json": JSON.stringify({
          type: "object",
          additionalProperties: false,
          required: ["speed"],
          properties: {
            target: { type: "string", enum: ["low", "high"], default: "low" },
            speed: { type: "string", enum: ["fast", "slow"], default: "slow", "x-tansu-role": "editor" },
            note: { type: "string", "x-tansu-role": "editor" },
          },
        }),
      },
    });
    const lines: string[] = [];
    const server = await l.boot({ log: (line) => lines.push(line) });
    expect(seen()).toEqual([{ target: "low", speed: "slow" }]);
    expect(await readPluginConfig(server.database.db, "watcher")).toEqual({ target: 7, mode: "fast" });
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({ level: "warn", plugin: "watcher", fields: ["mode", "speed", "target"] }),
    );
    const admin = await signIn(server, "admin");
    const editor = await session(server, "editor");
    const get = async (cookie: Record<string, string>) =>
      (await server.app.request("/api/_tansu/plugins/watcher/config", { headers: cookie })).json();
    const reviewed = async (cookie: Record<string, string>) =>
      ((await (await server.app.request("/api/_tansu/ui", { headers: cookie })).json()) as UiCatalog).settings;
    expect(await get(admin)).toMatchObject({
      config: { target: "low", speed: "slow" },
      invalid: { mode: "validation.unknown", target: "validation.type", speed: "validation.required" },
    });
    // An editor reads only about the fields it sees; only an admin's catalog flags the plugin.
    expect(await get(editor)).toMatchObject({ config: { speed: "slow" }, invalid: { speed: "validation.required" } });
    expect(await reviewed(admin)).toEqual([{ plugin: "watcher", title: "watcher:name", review: true }]);
    expect(await reviewed(editor)).toEqual([{ plugin: "watcher", title: "watcher:name" }]);

    // The editor's save fixes speed and drops mode; target stays invalid, hidden from the editor.
    const partial = await put(server, editor, { speed: "fast" });
    expect(await partial.json()).toEqual({ config: { speed: "fast" }, secrets: {}, invalid: {} });
    expect(await readPluginConfig(server.database.db, "watcher")).toEqual({ target: 7, speed: "fast" });
    expect(seen()?.at(-1)).toEqual({ target: "low", speed: "fast" });
    expect(await reviewed(admin)).toEqual([{ plugin: "watcher", title: "watcher:name", review: true }]);

    // The admin's save clears the list.
    expect((await put(server, admin, { target: "high", speed: "fast" })).status).toBe(200);
    expect(await readPluginConfig(server.database.db, "watcher")).toEqual({ target: "high", speed: "fast" });
    expect(seen()?.at(-1)).toEqual({ target: "high", speed: "fast" });
    expect(await get(admin)).toMatchObject({ invalid: {} });
    expect(await reviewed(admin)).toEqual([{ plugin: "watcher", title: "watcher:name" }]);
  });

  it("log a config.changed listener that throws, and still save", async () => {
    const lines: string[] = [];
    const server = await withWatcher(undefined, (line) => lines.push(line));
    const response = await put(server, await session(server, "admin"), { target: 13 });
    expect(response.status).toBe(200);
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        level: "error",
        message: "config.changed listener failed",
        plugin: "watcher",
        error: { name: "Error" },
      }),
    );
  });

  it("refuse a schema outside the dialect at boot, naming why, and 404 a plugin without settings", async () => {
    const lines: string[] = [];
    const bad = JSON.stringify({
      type: "object",
      properties: { key: { type: "string", "x-tansu-secret": true, default: "public" } },
    });
    const server = await withWatcher({ "config.schema.json": bad }, (line) => lines.push(line));
    const admin = await session(server, "admin");
    const response = await server.app.request("/api/_tansu/plugins/watcher/config", { headers: admin });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(
      /a secret has no default/,
    );
    expect((await put(server, admin, {})).status).toBe(409);
    expect(lines.some((line) => JSON.parse(line).message === "settings disabled")).toBe(true);
    expect((await server.app.request("/api/_tansu/plugins/nobody/config", { headers: admin })).status).toBe(404);
    expect((await put(server, admin, {})).status).toBe(409);
    expect(
      (
        await server.app.request("/api/_tansu/plugins/nobody/config", {
          method: "PUT",
          headers: { ...admin, "Content-Type": "application/json", Origin: "http://localhost" },
          body: "{}",
        })
      ).status,
    ).toBe(404);
  });

  it("report a schema file that is missing or not JSON", async () => {
    const server = await withWatcher({ "config.schema.json": "{" });
    const admin = await session(server, "admin");
    const response = await server.app.request("/api/_tansu/plugins/watcher/config", { headers: admin });
    expect(((await response.json()) as { error: { message: string } }).error.message).toBe(
      "config.schema.json: not valid JSON",
    );
  });
});

describe("effectiveConfig", () => {
  const schema = {
    type: "object",
    properties: {
      plain: { type: "integer" },
      fallback: { type: "integer", minimum: 1, default: 3 },
      link: { type: "object", properties: { url: { type: "string", format: "uri" }, label: { type: "string" } } },
    },
  } as ConfigSchema;

  it("keeps valid fields, defaults or drops invalid ones, and drops removed ones, listing each", () => {
    const stored = { plain: "1", fallback: 0, link: { url: "not a url", label: "kept?" }, gone: true };
    expect(effectiveConfig(schema, stored)).toEqual({
      config: { fallback: 3 },
      invalid: {
        gone: "validation.unknown",
        plain: "validation.type",
        fallback: "validation.tooSmall",
        "link.url": "validation.format",
      },
    });
    expect(stored).toEqual({ plain: "1", fallback: 0, link: { url: "not a url", label: "kept?" }, gone: true });
  });

  it("changes nothing in valid settings", () => {
    const stored = { plain: 1, link: { url: "https://example.org/", label: "x" } };
    expect(effectiveConfig(schema, stored)).toEqual({ config: stored, invalid: {} });
  });

  it("tells a role only about the fields it sees, and an admin about removed ones", () => {
    const invalid = { gone: "validation.unknown", plain: "validation.type", "link.url": "validation.format" };
    const visible = { ...schema, properties: { plain: schema.properties.plain } } as ConfigSchema;
    expect(visibleInvalid(invalid, schema, visible, false)).toEqual({ plain: "validation.type" });
    expect(visibleInvalid(invalid, schema, visible, true)).toEqual({
      gone: "validation.unknown",
      plain: "validation.type",
    });
  });
});
