import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineContract } from "@tansuhq/contracts";
import { createUser, type PasswordHasher, type Role, SAFE_MODE_REASON } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Booted, boot } from "../src/boot.ts";
import {
  clearSafeModeRecord,
  readSafeModeRecord,
  SAFE_MODE_FILE,
  type SafeModeRecord,
  safeModeIn,
  writeSafeModeRecord,
} from "../src/plugin-tree.ts";
import { redactLogLine, safeModeStatus } from "../src/safe-mode.ts";

// Safe mode (M2-09) from the server's side: the loader skips third-party
// plugins, and the admin reads the supervisor's record, redacted.

const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};

const contracts = new Map(
  [
    defineContract({
      id: "tally@1",
      kind: "query",
      cardinality: "single",
      methods: { total: { input: z.object({ month: z.string() }), output: z.number().int() } },
    }),
  ].map((c) => [c.id, c]),
);

function writePlugin(dir: string, id: string, manifest: Record<string, unknown>, entry: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: `tansu-plugin-${id}`,
      version: "1.0.0",
      type: "module",
      exports: { ".": "./index.js" },
      engines: { tansu: ">=0.0.0" },
      tansu: { manifest: 1, id, kind: "domain", runtimes: ["node"], ...manifest },
    }),
  );
  writeFileSync(join(dir, "index.js"), entry);
}

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
  delete (globalThis as { brokenRan?: unknown }).brokenRan;
});

/** A standard plugin, a standard consumer of a third-party provider, and that provider. */
function layout() {
  const base = mkdtempSync(join(tmpdir(), "tansu-safe-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const dataDir = join(base, "data");
  const standardDir = join(base, "standard");
  writePlugin(join(standardDir, "basics"), "basics", {}, "export default { setup() {} };\n");
  writePlugin(join(standardDir, "dial"), "dial", { requires: ["tally@1"] }, "export default { setup() {} };\n");
  writePlugin(
    join(dataDir, "plugins", "node_modules", "tansu-plugin-broken"),
    "broken",
    { provides: ["tally@1"] },
    `export default { setup(api) { globalThis.brokenRan = true; api.provide("tally@1", { total: () => 1 }); } };\n`,
  );
  writeFileSync(
    join(dataDir, "plugins", "package.json"),
    JSON.stringify({ dependencies: { "tansu-plugin-broken": "1.0.0" } }),
  );
  return {
    plugins: join(dataDir, "plugins"),
    async boot(safeMode: boolean) {
      const server = await boot({
        dataDir,
        webRoot,
        hasher,
        standardPluginsDir: standardDir,
        log: () => {},
        contracts,
        safeMode,
      });
      booted.push(server);
      return server;
    },
  };
}

async function session(server: Booted, role: Role) {
  await createUser(server.database.db, hasher, { username: role, password: "fifteen characters", role });
  const response = await server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: role, password: "fifteen characters" }),
  });
  return { Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}

const states = (server: Booted) =>
  Object.fromEntries(server.plugins.map((p) => [p.pluginId, p.state === "ready" ? "ready" : p.reason]));

const RECORD: SafeModeRecord = {
  package: "tansu-plugin-broken",
  version: "1.0.0",
  action: "install",
  at: "2026-01-02T03:04:05.000Z",
  log: [
    "server: listening on port 7070",
    JSON.stringify({ level: "error", message: "setup failed", plugin: "broken", amount: 4250, note: "rent" }),
    `server: boot failed: ${"x".repeat(1500)}`,
  ],
};

describe("safe mode", () => {
  it("loads the core and the standard plugins only, and runs no third-party code", async () => {
    const env = layout();
    const server = await env.boot(true);
    expect(states(server)).toEqual({
      basics: "ready",
      dial: "requires tally@1, whose provider safe mode skipped",
      broken: SAFE_MODE_REASON,
    });
    expect((globalThis as { brokenRan?: unknown }).brokenRan).toBeUndefined();
    expect((await server.app.request("/ready")).status).toBe(200);

    // The admin can still disable the plugin, then restart normally.
    const admin = await session(server, "admin");
    const plugins = (await (await server.app.request("/api/_tansu/plugins", { headers: admin })).json()) as {
      plugins: { pluginId: string; state: string }[];
    };
    expect(plugins.plugins.find((p) => p.pluginId === "broken")).toMatchObject({ state: "disabled" });
    const disabled = await server.app.request("/api/_tansu/plugins/disable", {
      method: "POST",
      headers: { ...admin, "Content-Type": "application/json" },
      body: JSON.stringify({ pluginId: "broken" }),
    });
    expect(disabled.status).toBe(202);
  });

  it("shows the admin the change and its last lines, redacted and cut", async () => {
    const env = layout();
    writeSafeModeRecord(env.plugins, RECORD);
    const server = await env.boot(true);
    const admin = await session(server, "admin");
    const response = await server.app.request("/api/_tansu/safe-mode", { headers: admin });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { active: boolean; change: unknown; log: string[] };
    expect(body.active).toBe(true);
    expect(body.change).toEqual({
      package: "tansu-plugin-broken",
      version: "1.0.0",
      action: "install",
      at: "2026-01-02T03:04:05.000Z",
    });
    expect(body.log[0]).toBe("server: listening on port 7070");
    expect(JSON.parse(body.log[1] as string)).toEqual({
      level: "error",
      message: "setup failed",
      plugin: "broken",
      amount: "[redacted]",
      note: "[redacted]",
    });
    expect(body.log[2]).toHaveLength(1001);
    expect(JSON.stringify(body)).not.toContain("4250");
    expect(JSON.stringify(body)).not.toContain("rent");

    const editor = await session(server, "editor");
    expect((await server.app.request("/api/_tansu/safe-mode", { headers: editor })).status).toBe(403);
  });

  it("is forced without a record, and off by default whatever the record says", async () => {
    const env = layout();
    let server = await env.boot(true);
    let admin = await session(server, "admin");
    expect(await (await server.app.request("/api/_tansu/safe-mode", { headers: admin })).json()).toEqual({
      active: true,
      change: null,
      log: [],
    });
    await server.close();
    booted.splice(0);

    writeSafeModeRecord(env.plugins, RECORD);
    server = await env.boot(false);
    expect(states(server)).toEqual({ basics: "ready", dial: "ready", broken: "ready" });
    admin = { Cookie: (await loginAgain(server)).Cookie };
    expect(await (await server.app.request("/api/_tansu/safe-mode", { headers: admin })).json()).toEqual({
      active: false,
    });
  });
});

async function loginAgain(server: Booted) {
  const response = await server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "fifteen characters" }),
  });
  return { Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}

describe("the safe-mode record", () => {
  it("is written, read back, refused when malformed, and cleared", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "tansu-record-")), "plugins");
    expect(readSafeModeRecord(dir)).toBeNull();
    const store = safeModeIn(dir);
    store.enter({ ...RECORD, action: "uninstall" });
    expect(readSafeModeRecord(dir)).toEqual({ ...RECORD, action: "uninstall" });
    writeFileSync(join(dir, SAFE_MODE_FILE), JSON.stringify({ ...RECORD, action: "other", log: [1, "kept"] }));
    expect(readSafeModeRecord(dir)).toEqual({ ...RECORD, action: "install", log: ["kept"] });
    writeFileSync(join(dir, SAFE_MODE_FILE), JSON.stringify({ ...RECORD, log: "nope" }));
    expect(readSafeModeRecord(dir)?.log).toEqual([]);
    writeFileSync(join(dir, SAFE_MODE_FILE), JSON.stringify({ package: 1 }));
    expect(readSafeModeRecord(dir)).toBeNull();
    store.leave();
    expect(readSafeModeRecord(dir)).toBeNull();
    clearSafeModeRecord(dir);
  });

  it("shows plain lines as they are and JSON lines redacted", () => {
    expect(redactLogLine("plain")).toBe("plain");
    expect(redactLogLine('{"broken json')).toBe('{"broken json');
    expect(redactLogLine('{"token":"abc"}')).toBe('{"token":"[redacted]"}');
    expect(safeModeStatus(false, RECORD)).toEqual({ active: false });
    const many = { ...RECORD, log: Array.from({ length: 80 }, (_, i) => `line ${i}`) };
    const status = safeModeStatus(true, many);
    expect(status.active && status.log).toHaveLength(50);
  });
});
