import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createUser, type PasswordHasher } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";
import { writePendingChange } from "../src/plugin-tree.ts";
import { applyPendingRestore, inspectDatabaseFile, PENDING_RESTORE, STAGING_DIR } from "../src/restore.ts";

// Export and restore of the whole database (M2-11): the download, the
// checks an upload must pass, the backup before it, and the swap at boot.

const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};
const PASSWORD = "fifteen characters";
const SQLITE = "application/vnd.sqlite3";

const running: Booted[] = [];
afterEach(async () => {
  for (const server of running.splice(0)) await server.close();
});

function folder() {
  const base = mkdtempSync(join(tmpdir(), "tansu-restore-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  return { base, webRoot, dataDir: join(base, "data") };
}

async function start(where: { webRoot: string; dataDir: string }, restarts: string[] = []) {
  const server = await boot({ ...where, hasher, log: () => {}, restart: () => restarts.push("restart") });
  running.push(server);
  return server;
}

async function signIn(server: Booted, username: string, role: "admin" | "editor" = "admin") {
  await createUser(server.database.db, hasher, { username, password: PASSWORD, role }).catch(() => {});
  const login = await server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  return { Cookie: login.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}

async function download(server: Booted, cookie: { Cookie: string }) {
  const response = await server.app.request("/api/_tansu/database", { headers: cookie });
  expect(response.status).toBe(200);
  return new Uint8Array(await response.arrayBuffer());
}

const upload = (server: Booted, cookie: { Cookie: string }, body: string | Uint8Array, type = SQLITE) =>
  server.app.request("/api/_tansu/restore", { method: "POST", headers: { ...cookie, "Content-Type": type }, body });

/** A copy of `bytes` with one more SQL statement run on it. */
function altered(dir: string, bytes: Uint8Array, statement: string): Uint8Array {
  const file = join(dir, `altered-${Math.random().toString(16).slice(2)}.sqlite`);
  writeFileSync(file, bytes);
  const client = new DatabaseSync(file);
  client.exec("PRAGMA journal_mode = DELETE");
  client.exec(statement);
  client.close();
  return readFileSync(file);
}

describe("inspectDatabaseFile", () => {
  it("tells a non-SQLite file, a damaged one, and one without Tansu's table", () => {
    const dir = mkdtempSync(join(tmpdir(), "tansu-inspect-"));
    writeFileSync(join(dir, "text.sqlite"), "not a database at all");
    expect(inspectDatabaseFile(join(dir, "text.sqlite"))).toEqual({ readable: false, reason: "not_sqlite" });
    writeFileSync(join(dir, "short.sqlite"), "SQLite");
    expect(inspectDatabaseFile(join(dir, "short.sqlite"))).toEqual({ readable: false, reason: "not_sqlite" });
    writeFileSync(
      join(dir, "damaged.sqlite"),
      Buffer.concat([Buffer.from("SQLite format 3\u0000"), Buffer.alloc(200, 7)]),
    );
    expect(inspectDatabaseFile(join(dir, "damaged.sqlite"))).toEqual({ readable: false, reason: "corrupt" });
    const plain = new DatabaseSync(join(dir, "plain.sqlite"));
    plain.exec("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1);");
    plain.close();
    expect(inspectDatabaseFile(join(dir, "plain.sqlite"))).toEqual({
      readable: true,
      integrity: ["ok"],
      migrations: null,
    });
  });

  it("swaps nothing in when no restore waits", () => {
    expect(applyPendingRestore(mkdtempSync(join(tmpdir(), "tansu-none-")))).toBe(false);
  });
});

describe("the database routes", () => {
  it("download a fresh copy for the admin only, leaving nothing staged", async () => {
    const where = folder();
    const server = await start(where);
    const admin = await signIn(server, "admin");
    const bytes = await download(server, admin);
    expect(new TextDecoder().decode(bytes.slice(0, 15))).toBe("SQLite format 3");
    const response = await server.app.request("/api/_tansu/database", { headers: admin });
    expect(response.headers.get("content-type")).toBe(SQLITE);
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="tansu-\d{8}T\d{9}Z-[0-9a-f]{8}\.sqlite"$/,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    await response.arrayBuffer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readdirSync(join(where.dataDir, STAGING_DIR))).toEqual([]);
    const editor = await signIn(server, "editor", "editor");
    expect((await server.app.request("/api/_tansu/database", { headers: editor })).status).toBe(403);
    expect((await upload(server, editor, bytes)).status).toBe(403);
  });

  it("restore another instance's database after a backup, at the next boot", async () => {
    // The source: an instance with a user the target lacks.
    const source = await start(folder());
    await signIn(source, "alice");
    const bytes = await download(source, await signIn(source, "admin"));

    const where = folder();
    const restarts: string[] = [];
    const target = await start(where, restarts);
    const admin = await signIn(target, "admin");
    const changeBackups = () =>
      readdirSync(join(where.dataDir, "backups")).filter((n) => n.startsWith("tansu-change-"));
    const before = changeBackups().length;
    const response = await upload(target, admin, bytes);
    expect(response.status).toBe(202);
    const body = (await response.json()) as {
      restarting: boolean;
      backup: string;
      unknownPlugins: string[];
      pending: number;
    };
    expect(body).toMatchObject({ restarting: true, unknownPlugins: [], pending: 0 });
    expect(changeBackups()).toHaveLength(before + 1);
    expect(changeBackups()).toContain(body.backup);
    expect(existsSync(join(where.dataDir, PENDING_RESTORE))).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(restarts).toEqual(["restart"]);
    // One change at a time: a second upload waits for the restart.
    expect((await upload(target, admin, bytes)).status).toBe(409);
    await target.close();
    running.splice(running.indexOf(target), 1);

    const again = await start(where);
    expect(existsSync(join(where.dataDir, PENDING_RESTORE))).toBe(false);
    const login = await again.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: PASSWORD }),
    });
    expect(login.status).toBe(200);
  });

  it("restore again after an unexpected failure, which frees the change slot", async () => {
    const where = folder();
    const target = await start(where);
    const admin = await signIn(target, "admin");
    const bytes = await download(target, admin);
    // A folder in the way makes the last step, the rename, fail.
    const pending = join(where.dataDir, PENDING_RESTORE);
    mkdirSync(pending);
    expect((await upload(target, admin, bytes)).status).toBe(500);
    expect(readdirSync(join(where.dataDir, "tmp"))).toEqual([]);
    rmdirSync(pending);
    expect((await upload(target, admin, bytes)).status).toBe(202);
  });

  it("refuse a non-SQLite file, a damaged one, a newer schema and a wrong type, changing nothing", async () => {
    const where = folder();
    const restarts: string[] = [];
    const server = await start(where, restarts);
    const admin = await signIn(server, "admin");
    const bytes = await download(server, admin);
    const scratch = mkdtempSync(join(tmpdir(), "tansu-upload-"));
    const backups = () => readdirSync(join(where.dataDir, "backups")).length;
    const count = backups();

    const refusals: [string | Uint8Array, string][] = [
      ["just some text", "not_sqlite"],
      [Buffer.concat([Buffer.from(bytes.slice(0, 100)), Buffer.alloc(bytes.length - 100, 0xff)]), "corrupt"],
      [
        altered(
          scratch,
          bytes,
          "INSERT INTO _tansu_migrations VALUES ('_tansu', '9999_future', 'x', '2030-01-01T00:00:00.000Z')",
        ),
        "newer_schema",
      ],
      [altered(scratch, bytes, "DROP TABLE _tansu_migrations"), "not_tansu"],
      [
        altered(scratch, bytes, "UPDATE _tansu_migrations SET checksum = 'other' WHERE plugin_id = '_tansu'"),
        "incompatible",
      ],
    ];
    for (const [body, code] of refusals) {
      const response = await upload(server, admin, body);
      expect(response.status, code).toBe(422);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(code);
    }
    const json = await upload(server, admin, "{}", "application/json");
    expect(((await json.json()) as { error: { code: string } }).error.code).toBe("not_sqlite");
    expect((await upload(server, admin, bytes, "application/octet-stream")).status).toBe(415);

    expect(backups()).toBe(count);
    expect(existsSync(join(where.dataDir, PENDING_RESTORE))).toBe(false);
    expect(readdirSync(join(where.dataDir, STAGING_DIR))).toEqual([]);
    expect(restarts).toEqual([]);

    mkdirSync(join(where.dataDir, "plugins"), { recursive: true });
    writePendingChange(join(where.dataDir, "plugins"), {
      package: "tansu-plugin-x",
      version: "1.0.0",
      at: new Date().toISOString(),
      rolledBack: false,
    });
    expect((await upload(server, admin, bytes)).status).toBe(409);
  });
});
