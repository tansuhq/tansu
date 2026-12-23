import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUser, type PasswordHasher, type Role, writePluginConfig } from "@tansuhq/core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { runDiagnostics } from "../src/admin.ts";
import { type Booted, boot } from "../src/boot.ts";
import { createRecentLog, type Diagnostics, LEFT_OUT, safeLogEntry, safeReason } from "../src/diagnostics.ts";

// The diagnostics bundle (ADR 0015). One value of every field class, all
// invented, goes in through each door a value can come by: a plugin's table,
// its settings, its log, its errors, the users and the environment. None of
// them may come out.

const PRIVATE = {
  amount: "731942",
  description: "dentist for the twins",
  merchant: "Blue Lighthouse Bakery",
  account: "Joint savings Harbour",
  symbol: "ZQXW",
  secret: "not a real key",
  setting: "Nextdoor Street 12",
  token: "not a real token",
  password: "fifteen characters",
  user: "wilhelmina",
  host: "finance.example.org",
};
const secretsIn = (text: string) => Object.entries(PRIVATE).filter(([, value]) => text.includes(value));

const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

const CONFIG_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string", title: "x:key", "x-tansu-secret": true },
    address: { type: "string", title: "x:address" },
    spare: { type: "string", title: "x:spare" },
  },
};

/** Logs everything private it has, every way a plugin can, then works or fails. */
const entry = (message: string, last: string) => `
const P = ${JSON.stringify(PRIVATE)};
export default { setup(api) {
  api.logger.warn(${message}, { ...P, name: P.account, kind: P.symbol, error: new Error(P.description) });
  api.logger.error("import failed", { error: "TypeError: " + P.description, plugin: "x", status: 7, state: P.symbol });
  ${last}
} };
`;

function writePlugin(dir: string, id: string, last = "") {
  mkdirSync(join(dir, "migrations"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: `tansu-plugin-${id}`,
      version: "1.2.3",
      type: "module",
      exports: { ".": "./index.js" },
      engines: { tansu: ">=0.0.0" },
      tansu: {
        manifest: 1,
        id,
        kind: "domain",
        runtimes: ["node"],
        migrations: "migrations",
        configSchema: "config.schema.json",
      },
    }),
  );
  writeFileSync(join(dir, "config.schema.json"), JSON.stringify(CONFIG_SCHEMA));
  writeFileSync(
    join(dir, "migrations", "0001_create.sql"),
    `CREATE TABLE ${id}_entries (merchant TEXT, description TEXT, account TEXT, amount INTEGER) STRICT;`,
  );
  // A message of ours is a constant (rule 29); somebody else's can say anything.
  const message = id === "ours" ? '"entry kept"' : '"bought at " + P.merchant + " for " + P.amount';
  writeFileSync(join(dir, "index.js"), entry(message, last));
}

function layout() {
  const base = mkdtempSync(join(tmpdir(), "tansu-diagnostics-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const dataDir = join(base, "data");
  const standardPluginsDir = join(base, "standard");
  writePlugin(join(standardPluginsDir, "ours"), "ours");
  const modules = join(dataDir, "plugins", "node_modules");
  writePlugin(join(modules, "tansu-plugin-theirs"), "theirs");
  writePlugin(join(modules, "tansu-plugin-broken"), "broken", `throw new Error("cannot read " + P.account);`);
  writeFileSync(
    join(dataDir, "plugins", "package.json"),
    JSON.stringify({ dependencies: { "tansu-plugin-theirs": "1.2.3", "tansu-plugin-broken": "1.2.3" } }),
  );
  return { dataDir, webRoot, standardPluginsDir };
}

async function start(at = layout()) {
  const lines: string[] = [];
  const open = async () => {
    const server = await boot({
      ...at,
      hasher,
      log: (line) => lines.push(line),
      variables: { TANSU_PUBLIC_URL: "set", TANSU_PORT: "unset" },
    });
    booted.push(server);
    return server;
  };
  let server = await open();
  const { db } = server.database;
  for (const id of ["ours", "theirs"])
    await writePluginConfig(db, id, { key: PRIVATE.secret, address: PRIVATE.setting }, new Date());
  await db.run(
    sql`INSERT INTO ours_entries VALUES (${PRIVATE.merchant}, ${PRIVATE.description}, ${PRIVATE.account}, ${Number(PRIVATE.amount)})`,
  );
  await createUser(db, hasher, { username: PRIVATE.user, password: PRIVATE.password, role: "admin" });
  // Again, so the plugins run with their settings and the log is this boot's.
  await booted.pop()?.close();
  server = await open();
  return { ...at, server, lines };
}

async function session(server: Booted, username: string) {
  const response = await server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: PRIVATE.password }),
  });
  return { Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}

async function command(dataDir: string, standardPluginsDir: string, env: Record<string, string> = {}) {
  const out: string[] = [];
  const io = { out: (line: string) => out.push(line), err: (line: string) => out.push(line) };
  expect(await runDiagnostics({ TANSU_DATA_DIR: dataDir, ...env }, { io, standardPluginsDir })).toBe(0);
  return { text: out.join("\n"), bundle: JSON.parse(out.join("\n")) as Diagnostics };
}

describe("GET /api/_tansu/diagnostics", () => {
  it("says what runs and how it is set up, and nothing private whatever door it came by", async () => {
    const { server, dataDir } = await start();
    const response = await server.app.request("/api/_tansu/diagnostics", {
      headers: await session(server, PRIVATE.user),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const text = await response.text();
    expect(secretsIn(text)).toEqual([]);
    expect(text).not.toContain(dataDir);

    const bundle = JSON.parse(text) as Diagnostics;
    expect(bundle).toMatchObject({
      bundle: 1,
      from: "server",
      versions: { tansu: "0.0.0", node: process.version, sqlite: expect.stringMatching(/^3\./) },
      configuration: { variables: { TANSU_PUBLIC_URL: "set", TANSU_PORT: "unset" }, problems: [] },
      safeMode: null,
      database: { state: "open", error: null },
      setUp: true,
    });
    const settings = { key: "set", address: "set", spare: "not set" };
    expect(bundle.plugins).toEqual([
      {
        package: "tansu-plugin-ours",
        id: "ours",
        version: "1.2.3",
        source: "standard",
        state: "ready",
        reason: null,
        settings,
      },
      expect.objectContaining({
        id: "broken",
        state: "disabled",
        reason: `setup: ${LEFT_OUT}`,
        settings: { key: "not set", address: "not set", spare: "not set" },
      }),
      expect.objectContaining({ id: "theirs", source: "installed", state: "ready", settings }),
    ]);
    expect(bundle.migrations.find(({ owner }) => owner === "ours")).toEqual({
      owner: "ours",
      applied: 1,
      last: "0001_create",
      pending: [],
      unknown: [],
      changed: [],
    });
  });

  it("keeps of a plugin's log line who wrote it, when, and the kind of error", async () => {
    const { server } = await start();
    const response = await server.app.request("/api/_tansu/diagnostics", {
      headers: await session(server, PRIVATE.user),
    });
    const { log } = (await response.json()) as Diagnostics;
    const of = (plugin: string) => log?.filter(({ fields }) => fields.plugin === plugin) ?? [];
    expect(of("theirs")[0]).toEqual({
      time: expect.stringMatching(/^\d{4}-/),
      level: "warn",
      message: LEFT_OUT,
      fields: { plugin: "theirs", error: "Error" },
    });
    expect(of("ours")[0]).toMatchObject({ message: "entry kept", fields: { plugin: "ours", error: "Error" } });
    expect(log).toContainEqual(expect.objectContaining({ level: "warn", message: "plugin disabled" }));
  });

  it("is an administrator's alone", async () => {
    const { server } = await start();
    for (const role of ["editor", "viewer"] as Role[]) {
      await createUser(server.database.db, hasher, { username: role, password: PRIVATE.password, role });
      const headers = await session(server, role);
      expect((await server.app.request("/api/_tansu/diagnostics", { headers })).status, role).toBe(403);
    }
    expect((await server.app.request("/api/_tansu/diagnostics")).status).toBe(401);
  });
});

describe("the diagnostics command", () => {
  it("gives the same shape beside the server, without a log", async () => {
    const { server, dataDir, standardPluginsDir } = await start();
    const response = await server.app.request("/api/_tansu/diagnostics", {
      headers: await session(server, PRIVATE.user),
    });
    const fromServer = (await response.json()) as Diagnostics;
    const { text, bundle } = await command(dataDir, standardPluginsDir, {
      TANSU_PUBLIC_URL: `https://${PRIVATE.host}`,
    });
    expect(secretsIn(text)).toEqual([]);
    expect(Object.keys(bundle)).toEqual(Object.keys(fromServer));
    expect(bundle).toMatchObject({ from: "command", log: null, setUp: true });
    expect(bundle.plugins).toEqual(fromServer.plugins);
    expect(bundle.migrations).toEqual(fromServer.migrations);
    expect(bundle.configuration.variables).toMatchObject({ TANSU_PUBLIC_URL: "set", TANSU_LOG_LEVEL: "unset" });
  });

  it("answers when the server cannot start: a file that is no database, none at all, a refused setting", async () => {
    const at = layout();
    expect((await command(at.dataDir, at.standardPluginsDir)).bundle).toMatchObject({
      database: { state: "missing", error: null, bytes: null },
      setUp: null,
    });

    writeFileSync(join(at.dataDir, "tansu.sqlite"), `not a database: ${PRIVATE.merchant}`.repeat(200));
    const { text, bundle } = await command(at.dataDir, at.standardPluginsDir, {
      TANSU_LOG_LEVEL: PRIVATE.token,
      TANSU_NPM_REGISTRY_FILE: "/nowhere",
    });
    expect(secretsIn(text)).toEqual([]);
    expect(bundle.database).toMatchObject({ state: "unreadable", error: "SQLite 26" });
    expect(bundle.plugins.map(({ id, state }) => [id, state])).toEqual([
      ["ours", null],
      ["broken", null],
      ["theirs", null],
    ]);
    expect(bundle.configuration.problems).toEqual([
      "TANSU_NPM_REGISTRY_FILE: the file cannot be read",
      "TANSU_LOG_LEVEL: must be one of debug, info, warn, error",
    ]);
    expect(bundle.configuration.variables).toMatchObject({ TANSU_NPM_REGISTRY: "file", TANSU_LOG_LEVEL: "set" });
  });

  it("names the migrations that keep a server from starting", async () => {
    const { server, dataDir, standardPluginsDir } = await start();
    await server.database.db.run(
      sql`INSERT INTO _tansu_migrations (plugin_id, migration_id, checksum, applied_at) VALUES ('ours', '0009_from_later', 'x', '2026-01-01T00:00:00.000Z')`,
    );
    const dir = join(standardPluginsDir, "ours", "migrations");
    writeFileSync(join(dir, "0001_create.sql"), `${readFileSync(join(dir, "0001_create.sql"), "utf8")}\n-- edited`);
    writeFileSync(join(dir, "0002_more.sql"), "SELECT 1;");
    const { bundle } = await command(dataDir, standardPluginsDir);
    expect(bundle.migrations.find(({ owner }) => owner === "ours")).toEqual({
      owner: "ours",
      applied: 2,
      last: "0009_from_later",
      pending: ["0002_more"],
      unknown: ["0009_from_later"],
      changed: ["0001_create"],
    });
  });
});

describe("what is kept of a line", () => {
  const line = (record: Record<string, unknown>) => JSON.stringify({ level: "error", message: "m", ...record });

  it("keeps the core's own fields when they look like identifiers, and drops every other field", () => {
    expect(
      safeLogEntry(
        line({ plugin: "ours", job: PRIVATE.merchant, count: 3, warning: "x", file: "Budget 2026.csv", tool: "a__b" }),
        "core",
      )?.fields,
    ).toEqual({ plugin: "ours", job: LEFT_OUT, count: 3, tool: "a__b" });
    expect(safeLogEntry(line({ symbol: PRIVATE.symbol, plugin: "ours", count: 3 }), "standard plugin")?.fields).toEqual(
      {
        plugin: "ours",
      },
    );
  });

  it("reduces an error to its kind", () => {
    const kind = (error: unknown) => safeLogEntry(line({ error }), "core")?.fields.error;
    expect(kind({ name: "SqliteError", code: "ERR_X", detail: PRIVATE.merchant })).toBe("SqliteError ERR_X");
    expect(kind({ name: PRIVATE.merchant })).toBe(LEFT_OUT);
    expect(kind(`TypeError: ${PRIVATE.merchant}`)).toBe("TypeError");
    expect(kind(PRIVATE.merchant)).toBe(LEFT_OUT);
    expect(kind(null)).toBeUndefined();
  });

  it("refuses what is not a log line, and reads a bad time or level as none and info", () => {
    expect(safeLogEntry(PRIVATE.merchant, "core")).toBeNull();
    expect(safeLogEntry("null", "core")).toBeNull();
    expect(safeLogEntry(JSON.stringify({ time: PRIVATE.merchant, level: PRIVATE.token }), "core")).toEqual({
      time: null,
      level: "info",
      message: "",
      fields: {},
    });
  });

  it("strips addresses and paths from a reason", () => {
    expect(
      safeReason(
        `cannot read /data/plugins/x/a.json, C:\\Users\\w\\b, https://${PRIVATE.host}/x, w@example.org, 10.0.0.7`,
      ),
    ).toBe("cannot read [path], [path], [address] [address] [address]");
    expect(safeReason("engines.tansu ^2.0.0 excludes this core (1.4.0)")).toBe(
      "engines.tansu ^2.0.0 excludes this core (1.4.0)",
    );
  });

  it("keeps the last lines only", () => {
    const recent = createRecentLog(2);
    for (const count of [1, 2, 3]) recent.add(line({ count }), "core");
    recent.add("plain text", "core");
    expect(recent.entries().map(({ fields }) => fields.count)).toEqual([2, 3]);
  });
});
