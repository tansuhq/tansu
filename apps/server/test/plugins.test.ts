import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineContract } from "@tansuhq/contracts";
import { createUser, type PasswordHasher, PluginLoadError, plugins as pluginsTable, type Role } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Booted, boot } from "../src/boot.ts";

// Boot steps 3 to 5 end to end: fixture plugins written to disk as a
// standard plugin directory and as packages installed under /data/plugins.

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

const GREETER = `export default {
  setup(api) {
    globalThis.greeterApi = api;
    api.routes((app) => {
      app.get("/hello", (c) => c.json({ hello: c.get("user").id, plugin: api.plugin.id, today: api.clock.today() }));
      app.post("/hello", (c) => c.json({ written: true }));
    });
  },
};
`;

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
  delete (globalThis as { greeterApi?: unknown }).greeterApi;
});

const states = (server: Booted) =>
  Object.fromEntries(
    server.plugins.map((p) => [p.pluginId ?? p.packageName, p.state === "ready" ? "ready" : p.reason]),
  );

async function session(server: Booted, role: Role) {
  await createUser(server.database.db, hasher, { username: role, password: "fifteen characters", role });
  const response = await server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: role, password: "fifteen characters" }),
  });
  return { Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}

describe("plugin logs (rule 29)", () => {
  const LOGGER = `export default {
  setup(api) {
    const transaction = { id: 7, amount: 4250, description: "Weekly shop", merchant: "Harbourside", splits: [{ amount: 1250 }] };
    api.logger.debug("row read", { transaction });
    api.logger.info("imported", { rows: 1, transaction });
  },
};
`;

  it("reach the process log redacted, stamped and filtered by TANSU_LOG_LEVEL", async () => {
    const env = layout();
    env.standard("ledger", { entry: LOGGER });
    const lines: string[] = [];
    await env.boot({ log: (line) => lines.push(line), logLevel: "info" });
    const ours = lines.map((line) => JSON.parse(line)).filter((line) => line.plugin === "ledger");
    expect(ours).toEqual([
      {
        time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        level: "info",
        message: "imported",
        plugin: "ledger",
        rows: 1,
        transaction: {
          id: 7,
          amount: "[redacted]",
          description: "[redacted]",
          merchant: "[redacted]",
          splits: [{ amount: "[redacted]" }],
        },
      },
    ]);
    for (const leak of ["4250", "Weekly", "Harbourside", "1250"]) expect(lines.join("\n")).not.toContain(leak);
  });
});

describe("plugin locales", () => {
  it("are served from each ready plugin's locales directory, without a session", async () => {
    const env = layout();
    env.standard("ledger", {
      manifest: { locales: "locales" },
      files: { "locales/en.json": '{"name":"Ledger"}', "locales/it.json": '{"name":"Registro"}' },
    });
    env.installed("broken", {
      manifest: { locales: "locales" },
      entry: "export default {};\n",
      files: { "locales/en.json": '{"name":"Broken"}' },
    });
    const server = await env.boot();
    const it_ = await server.app.request("/api/_tansu/locales/ledger/it");
    expect(it_.status).toBe(200);
    expect(await it_.json()).toEqual({ name: "Registro" });
    expect((await server.app.request("/api/_tansu/locales/broken/en")).status).toBe(404);
  });
});

describe("plugin loading", () => {
  it("loads a valid standard and installed plugin, records them and becomes ready", async () => {
    const env = layout();
    env.standard("greeter", { entry: GREETER });
    env.installed("notes", {
      manifest: { migrations: "migrations" },
      files: { "migrations/0001_create_notes.sql": "CREATE TABLE notes_items (id INTEGER PRIMARY KEY) STRICT;\n" },
    });
    const server = await env.boot();
    expect(states(server)).toEqual({ greeter: "ready", notes: "ready" });
    expect((await server.app.request("/ready")).status).toBe(200);
    const rows = await server.database.db.select().from(pluginsTable).all();
    expect(rows.map((r) => [r.packageName, r.pluginId, r.version, r.source, r.state])).toEqual([
      ["tansu-plugin-greeter", "greeter", "1.0.0", "standard", "ready"],
      ["tansu-plugin-notes", "notes", "1.0.0", "installed", "ready"],
    ]);
    const tables = await server.database.db.all<{ name: string }>(
      "SELECT name FROM sqlite_schema WHERE name = 'notes_items'" as never,
    );
    expect(tables).toEqual([{ name: "notes_items" }]);
  });

  it.each<[string, Fixture, RegExp]>([
    ["a bad manifest", { manifest: { id: "core" } }, /^invalid manifest: tansu\.id: this id is reserved/],
    ["an engines mismatch", { pkg: { engines: { tansu: "^9.0.0" } } }, /^engines\.tansu \^9\.0\.0 excludes this core/],
    ["no engines", { pkg: { engines: {} } }, /^engines\.tansu is missing/],
    ["another runtime", { manifest: { runtimes: ["workerd"] } }, /^runtimes does not include node$/],
    ["a setup that throws", { entry: "export default { setup() { throw new Error('boom'); } };" }, /^setup: boom$/],
    [
      "a route mount that throws",
      { entry: "export default { setup(api) { api.routes(() => { throw new Error('bad route'); }); } };" },
      /^setup: bad route$/,
    ],
    ["no definePlugin export", { entry: "export const nothing = 1;" }, /^setup: the entry's default export/],
    ["an entry that fails to import", { entry: "throw new Error('at import');" }, /^setup: at import$/],
    ["no entry", { pkg: { exports: undefined } }, /^setup: package\.json has no exports/],
    [
      "a broken migration",
      { manifest: { migrations: "migrations" }, files: { "migrations/0001_create_x.sql": "CREATE TABLE (;" } },
      /^migrations: broken\/0001_create_x: failed/,
    ],
    ["a missing migrations directory", { manifest: { migrations: "migrations" } }, /^migrations: .*migrations/],
  ])("disables an installed plugin with %s and still becomes ready", async (_name, fixture, reason) => {
    const env = layout();
    env.installed("broken", fixture);
    env.installed("fine");
    const server = await env.boot();
    const broken = server.plugins.find((p) => p.packageName === "tansu-plugin-broken");
    expect(broken?.state).toBe("disabled");
    expect(broken?.reason).toMatch(reason);
    expect(states(server).fine).toBe("ready");
    expect((await server.app.request("/ready")).status).toBe(200);
    const row = (await server.database.db.select().from(pluginsTable).all()).find(
      (r) => r.packageName === "tansu-plugin-broken",
    );
    expect(row?.state).toBe("disabled");
    expect(row?.reason).toMatch(reason);
  });

  it("disables an installed plugin whose package.json is unreadable", async () => {
    const env = layout();
    env.installed("fine");
    mkdirSync(join(env.dataDir, "plugins", "node_modules", "ghost"), { recursive: true });
    writeFileSync(
      join(env.dataDir, "plugins", "package.json"),
      JSON.stringify({ dependencies: { "tansu-plugin-fine": "1", ghost: "1" } }),
    );
    const server = await env.boot();
    expect(server.plugins.find((p) => p.packageName.includes("ghost"))?.reason).toBe("package.json: missing");
  });

  it("disables a setup that does not finish in time", async () => {
    const env = layout();
    env.installed("slow", { entry: "export default { setup() { return new Promise(() => {}); } };" });
    const server = await env.boot({ setupTimeoutMs: 50 });
    expect(states(server)).toEqual({ slow: "setup: setup did not finish within 0.05 s" });
  });

  it("disables installed duplicates of an id, keeping the standard plugin", async () => {
    const env = layout();
    env.standard("greeter", { entry: GREETER });
    env.installed("copy", { manifest: { id: "greeter" } });
    const server = await env.boot();
    expect(server.plugins.map((p) => [p.packageName, p.state, p.reason])).toEqual([
      ["tansu-plugin-greeter", "ready", null],
      ["tansu-plugin-copy", "disabled", "duplicate plugin id greeter"],
    ]);
  });

  it("refuses registration once setup has returned", async () => {
    const env = layout();
    env.standard("greeter", { entry: GREETER });
    await env.boot();
    const api = (globalThis as { greeterApi?: { routes: (m: () => void) => void } }).greeterApi;
    expect(() => api?.routes(() => {})).toThrow("greeter: api.routes is only available during setup");
  });

  it("loads a theme without running code", async () => {
    const env = layout();
    env.installed("harbour", {
      manifest: {
        kind: "theme",
        runtimes: undefined,
        theme: { css: "theme.css", palette: "palette.json", modes: ["light"] },
      },
      entry: "throw new Error('a theme has no code to run');",
      pkg: { exports: undefined },
    });
    const server = await env.boot();
    expect(states(server)).toEqual({ harbour: "ready" });
  });

  it.each<[string, Fixture]>([
    ["a bad manifest", { manifest: { kind: "widget" } }],
    ["a setup that throws", { entry: "export default { setup() { throw new Error('boom'); } };" }],
  ])("fails the boot for a standard plugin with %s", async (_name, fixture) => {
    const env = layout();
    env.standard("core-ish", fixture);
    await expect(env.boot()).rejects.toThrow(PluginLoadError);
    await expect(env.boot()).rejects.toThrow(/standard plugin tansu-plugin-core-ish failed/);
  });

  it("fails the boot for two standard plugins with one id", async () => {
    const env = layout();
    env.standard("one", { manifest: { id: "same" } });
    env.standard("two", { manifest: { id: "same" } });
    await expect(env.boot()).rejects.toThrow(/duplicate plugin id same/);
  });
});

describe("plugin routes", () => {
  it("mount under /api/p/<id>/ behind the default role rules", async () => {
    const env = layout();
    env.standard("greeter", { entry: GREETER });
    const server = await env.boot();

    expect((await server.app.request("/api/p/greeter/hello")).status).toBe(401);
    const viewer = await session(server, "viewer");
    const read = await server.app.request("/api/p/greeter/hello", { headers: viewer });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      hello: 1,
      plugin: "greeter",
      today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(read.headers.get("Cache-Control")).toBe("no-store");

    const write = { method: "POST", headers: { ...viewer, "Content-Type": "application/json" }, body: "{}" };
    expect((await server.app.request("/api/p/greeter/hello", write)).status).toBe(403);
    const editor = await session(server, "editor");
    const allowed = await server.app.request("/api/p/greeter/hello", {
      ...write,
      headers: { ...editor, "Content-Type": "application/json" },
    });
    expect(allowed.status).toBe(200);

    const form = await server.app.request("/api/p/greeter/hello", {
      method: "POST",
      headers: { ...editor, "Content-Type": "application/x-www-form-urlencoded" },
      body: "a=1",
    });
    expect(form.status).toBe(415);
    expect((await server.app.request("/api/p/other/hello", { headers: viewer })).status).toBe(404);
  });

  it("are not mounted for a disabled plugin", async () => {
    const env = layout();
    env.installed("greeter", { entry: GREETER, pkg: { engines: { tansu: "^9.0.0" } } });
    const server = await env.boot();
    const viewer = await session(server, "viewer");
    expect((await server.app.request("/api/p/greeter/hello", { headers: viewer })).status).toBe(404);
  });
});

const PROVIDER = (n: number) => `export default {
  setup(api) {
    api.provide("tally@1", { total: () => ${n} });
  },
};
`;

const CONSUMER = `export default {
  setup(api) {
    api.on("contract.changed", (event) => { globalThis.consumerEvents = [...(globalThis.consumerEvents ?? []), event]; });
    api.routes((app) => {
      app.get("/total", async (c) => c.json({ total: await api.contracts.get("tally@1").total({ month: "2026-01" }) }));
      app.get("/parts", async (c) => c.json({ parts: api.contracts.get("parts@1") }));
    });
  },
};
`;

describe("contract resolution at boot", () => {
  it("wires a consumer to the provider and reports a missing optional contract as null", async () => {
    const env = layout();
    env.standard("counter", { entry: PROVIDER(42), manifest: { provides: ["tally@1"] } });
    env.installed("reader", { entry: CONSUMER, manifest: { requires: ["tally@1"], optional: ["parts@1"] } });
    const server = await env.boot();
    expect(states(server)).toEqual({ counter: "ready", reader: "ready" });
    const viewer = await session(server, "viewer");
    expect(await (await server.app.request("/api/p/reader/total", { headers: viewer })).json()).toEqual({ total: 42 });
    expect(await (await server.app.request("/api/p/reader/parts", { headers: viewer })).json()).toEqual({
      parts: null,
    });
    expect(server.warnings).toEqual([]);
  });

  it("disables a consumer whose requires has no provider, and what depended on it", async () => {
    const env = layout();
    env.installed("reader", { entry: CONSUMER, manifest: { requires: ["tally@1"] } });
    env.installed("relay", {
      entry: `export default { setup(api) { api.provide("parts@1", { list: () => [] }); } };`,
      manifest: { provides: ["parts@1"], requires: ["tally@1"] },
    });
    env.installed("top", { manifest: { requires: ["parts@1"] } });
    const server = await env.boot();
    expect(states(server)).toEqual({
      reader: "requires tally@1, which no ready plugin provides",
      relay: "requires tally@1, which no ready plugin provides",
      top: "requires parts@1, which no ready plugin provides",
    });
    expect((await server.app.request("/ready")).status).toBe(200);
  });

  it("disables a plugin that declares a contract but does not register it, or uses an unknown one", async () => {
    const env = layout();
    env.installed("lazy", { manifest: { provides: ["tally@1"] } });
    env.installed("future", { manifest: { requires: ["unheard-of@3"] } });
    env.installed("sloppy", {
      entry: `export default { setup(api) { api.provide("tally@1", { total: () => 1 }); } };`,
    });
    const server = await env.boot();
    expect(states(server)).toEqual({
      lazy: "provides tally@1 but did not register it during setup",
      future: "unheard-of@3 is not a contract this core knows",
      sloppy: "setup: sloppy: tally@1 is not in the manifest's provides",
    });
  });

  it("picks a default among several single providers and warns", async () => {
    const env = layout();
    env.installed("beta", { entry: PROVIDER(2), manifest: { provides: ["tally@1"] } });
    env.installed("alpha", { entry: PROVIDER(1), manifest: { provides: ["tally@1"] } });
    env.installed("reader", { entry: CONSUMER, manifest: { requires: ["tally@1"] } });
    const server = await env.boot();
    expect(server.warnings).toEqual(["tally@1 has 2 providers (alpha, beta) and no admin choice; using alpha"]);
    const viewer = await session(server, "viewer");
    expect(await (await server.app.request("/api/p/reader/total", { headers: viewer })).json()).toEqual({ total: 1 });
  });
});
