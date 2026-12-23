import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUser, type PasswordHasher, purgePlugin } from "@tansuhq/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Booted, boot } from "../src/boot.ts";
import { pendingChangeIn, readPendingChange } from "../src/plugin-tree.ts";
import { type FakeRegistry, pluginPackage, startRegistry } from "./registry.ts";

// Uninstall and purge (M2-08) across real restarts: each boot is a new
// process's view of the same data directory, as the supervisor gives it.

const NOTES = "tansu-plugin-notes";
const MIGRATION = "CREATE TABLE notes_entries (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT;\n";

let registry: FakeRegistry;
beforeAll(async () => {
  registry = await startRegistry([
    {
      pkg: pluginPackage(NOTES, "1.0.0", { id: "notes", kind: "domain", migrations: "migrations" }),
      files: { "migrations/0001_entries.sql": MIGRATION },
    },
  ]);
}, 60_000);
afterAll(() => registry.close());

const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};

function instance(standardPluginsDir?: string) {
  const base = mkdtempSync(join(tmpdir(), "tansu-uninstall-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const dataDir = join(base, "data");
  const pluginsDir = join(dataDir, "plugins");
  let current: Booted | null = null;
  let cookie = "";
  const restart = vi.fn();

  // A new process on the same data; the supervisor confirms the change once it is ready.
  async function start() {
    await current?.close();
    current = await boot({
      dataDir,
      webRoot,
      hasher,
      log: (line) => process.env.DEBUG_T && console.log(line),
      npmRegistry: registry.url,
      restart,
      ...(standardPluginsDir ? { standardPluginsDir } : {}),
    });
    if (readPendingChange(pluginsDir)) pendingChangeIn(pluginsDir, async () => {}).clear();
    if (!cookie) {
      await createUser(current.database.db, hasher, {
        username: "admin",
        password: "fifteen characters",
        role: "admin",
      });
    }
    const login = await current.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "fifteen characters" }),
    });
    cookie = login.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    return current;
  }
  const server = () => current as Booted;
  const request = (method: string, path: string, body?: unknown) =>
    server().app.request(`/api/_tansu${path}`, {
      method,
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const rows = async () => server().database.db.all<{ body: string }>(sql`SELECT body FROM notes_entries ORDER BY id`);
  return { start, server, request, rows, restart, pluginsDir, close: () => current?.close() };
}

describe("uninstall and purge", () => {
  it("uninstalls through the restart, keeps the data for a reinstall, then purges it after a backup", async () => {
    const env = instance();
    await env.start();
    expect((await env.request("POST", "/plugins/install", { name: NOTES, version: "1.0.0" })).status).toBe(202);
    await env.start();
    expect(env.server().plugins.find((p) => p.pluginId === "notes")?.state).toBe("ready");
    await env.server().database.db.run(sql`INSERT INTO notes_entries (body) VALUES ('synthetic note')`);
    await env
      .server()
      .database.db.run(
        sql`INSERT INTO _tansu_settings (owner, key, value, updated_at) VALUES ('notes', 'config', '{}', 'synthetic')`,
      );

    // Purge refuses an installed plugin, and nothing is left over yet.
    const refused = await env.request("POST", "/plugins/purge", { pluginId: "notes" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "installed" } });
    expect(await (await env.request("GET", "/plugins/leftovers")).json()).toEqual({ leftovers: [] });

    const uninstall = await env.request("POST", "/plugins/uninstall", { name: NOTES });
    expect(uninstall.status).toBe(202);
    expect(await uninstall.json()).toEqual({ package: NOTES, version: "1.0.0", restarting: true });
    expect(readPendingChange(env.pluginsDir)).toMatchObject({ package: NOTES, action: "uninstall" });
    await vi.waitFor(() => expect(env.restart).toHaveBeenCalled());
    await env.start();
    expect(env.server().plugins.map((p) => p.pluginId)).not.toContain("notes");
    const leftovers = (await (await env.request("GET", "/plugins/leftovers")).json()) as { leftovers: unknown[] };
    expect(leftovers.leftovers).toEqual([
      {
        pluginId: "notes",
        package: NOTES,
        tables: [{ name: "notes_entries", rows: 1, bytes: expect.any(Number) }],
        settings: true,
      },
    ]);

    // A reinstall finds the old data; its migration does not run again.
    expect((await env.request("POST", "/plugins/install", { name: NOTES, version: "1.0.0" })).status).toBe(202);
    await env.start();
    expect(await env.rows()).toEqual([{ body: "synthetic note" }]);

    expect((await env.request("POST", "/plugins/uninstall", { name: NOTES })).status).toBe(202);
    await env.start();
    const purged = await env.request("POST", "/plugins/purge", { pluginId: "notes" });
    expect(purged.status).toBe(200);
    expect(await purged.json()).toEqual({ pluginId: "notes", tables: ["notes_entries"] });
    const db = env.server().database.db;
    expect(await db.all(sql`SELECT name FROM sqlite_master WHERE name = 'notes_entries'`)).toEqual([]);
    expect(await db.all(sql`SELECT * FROM _tansu_migrations WHERE plugin_id = 'notes'`)).toEqual([]);
    expect(await db.all(sql`SELECT * FROM _tansu_settings WHERE owner = 'notes'`)).toEqual([]);
    expect(await db.all(sql`SELECT * FROM _tansu_plugins WHERE plugin_id = 'notes'`)).toEqual([]);
    expect(await (await env.request("GET", "/plugins/leftovers")).json()).toEqual({ leftovers: [] });
    expect((await env.request("POST", "/plugins/purge", { pluginId: "notes" })).status).toBe(404);
    await env.close();
  }, 120_000);

  it("purges nothing when the backup fails, and validates the request", async () => {
    const env = instance();
    await env.start();
    const db = env.server().database.db;
    await db.run(sql`CREATE TABLE gone_items (id INTEGER PRIMARY KEY) STRICT`);
    await db.run(sql`CREATE TABLE gone_extra_rows (id INTEGER PRIMARY KEY) STRICT`);
    await db.run(sql`INSERT INTO _tansu_migrations (plugin_id, migration_id, checksum, applied_at)
      VALUES ('gone', '0001_items', 'x', 'synthetic'), ('gone-extra', '0001_rows', 'y', 'synthetic')`);
    const failing = await purgePlugin(db, "gone", {
      loaded: new Set(),
      backup: async () => {
        throw new Error("disk full");
      },
    });
    expect(failing).toMatchObject({ ok: false, status: 500, code: "backup_failed" });
    expect(await db.all(sql`SELECT name FROM sqlite_master WHERE name = 'gone_items'`)).toHaveLength(1);
    expect(await db.all(sql`SELECT * FROM _tansu_migrations WHERE plugin_id = 'gone'`)).toHaveLength(1);

    // `gone_` must not take the tables of `gone-extra`, whose prefix is longer.
    expect(await purgePlugin(db, "gone", { loaded: new Set(), backup: async () => "" })).toEqual({
      ok: true,
      pluginId: "gone",
      tables: ["gone_items"],
    });
    expect(await db.all(sql`SELECT name FROM sqlite_master WHERE name = 'gone_extra_rows'`)).toHaveLength(1);

    for (const body of [{ pluginId: "Bad Id" }, { pluginId: "_tansu" }, "nope"])
      expect((await env.request("POST", "/plugins/purge", body)).status).toBe(422);
    await env.close();
  });

  it("purges tables that refer to each other, whatever their names", async () => {
    const env = instance();
    await env.start();
    const db = env.server().database.db;
    // Alphabetically the parent comes first, and `gone_x` and `gone_y` refer to each other.
    await db.run(sql`CREATE TABLE gone_a (id INTEGER PRIMARY KEY) STRICT`);
    await db.run(
      sql`CREATE TABLE gone_b (id INTEGER PRIMARY KEY, a INTEGER NOT NULL REFERENCES gone_a (id) ON DELETE RESTRICT) STRICT`,
    );
    await db.run(sql`CREATE TABLE gone_x (id INTEGER PRIMARY KEY, y INTEGER REFERENCES gone_y (id)) STRICT`);
    await db.run(sql`CREATE TABLE gone_y (id INTEGER PRIMARY KEY, x INTEGER REFERENCES gone_x (id)) STRICT`);
    await db.run(sql`INSERT INTO gone_a VALUES (1)`);
    await db.run(sql`INSERT INTO gone_b VALUES (1, 1)`);
    await db.run(sql`INSERT INTO gone_x VALUES (1, NULL)`);
    await db.run(sql`INSERT INTO gone_y VALUES (1, 1)`);
    await db.run(sql`UPDATE gone_x SET y = 1`);
    await db.run(sql`INSERT INTO _tansu_migrations (plugin_id, migration_id, checksum, applied_at)
      VALUES ('gone', '0001_items', 'x', 'synthetic')`);
    const purged = await env.request("POST", "/plugins/purge", { pluginId: "gone" });
    expect(purged.status).toBe(200);
    const { tables } = (await purged.json()) as { tables: string[] };
    expect([...tables].sort()).toEqual(["gone_a", "gone_b", "gone_x", "gone_y"]);
    expect(await db.all(sql`SELECT name FROM sqlite_master WHERE name LIKE 'gone%'`)).toEqual([]);
    expect(await db.all(sql`PRAGMA foreign_key_check`)).toEqual([]);
    await env.close();
  });

  it("lists only plugins, not the core's or a user's settings", async () => {
    const env = instance();
    await env.start();
    await env.server().database.db.run(sql`INSERT INTO _tansu_settings (owner, key, value, updated_at)
      VALUES ('user:1', 'locale', '{}', 'synthetic'), ('tansu', 'x', '{}', 'synthetic'), ('gone', 'config', '{}', 'synthetic')`);
    expect(await (await env.request("GET", "/plugins/leftovers")).json()).toEqual({
      leftovers: [{ pluginId: "gone", package: null, tables: [], settings: true }],
    });
    await env.close();
  });

  it("refuses to uninstall a standard plugin, a package that is not installed, or a bad name", async () => {
    const env = instance(join(import.meta.dirname, "..", "..", "..", "plugins"));
    await env.start();
    const standard = await env.request("POST", "/plugins/uninstall", { name: "@tansuhq/plugin-greeting-provider" });
    expect(standard.status).toBe(422);
    expect(await standard.json()).toMatchObject({ error: { code: "standard_plugin" } });
    expect(await (await env.request("POST", "/plugins/uninstall", { name: "../x" })).json()).toMatchObject({
      error: { code: "validation", fields: { name: "invalid" } },
    });
    const missing = await env.request("POST", "/plugins/uninstall", { name: NOTES });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "not_installed" } });
    expect(existsSync(join(env.pluginsDir, ".pending.json"))).toBe(false);
    // A standard plugin is loaded, so purge refuses it too.
    expect((await env.request("POST", "/plugins/purge", { pluginId: "greeting-provider" })).status).toBe(409);
    await env.close();
  });
});
