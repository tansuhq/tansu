import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  apiTokens,
  CORE_MIGRATIONS_OWNER,
  changePassword,
  countUsers,
  createSession,
  createUser,
  type DatabaseAdapter,
  findUser,
  loginTickets,
  type PasswordHasher,
  passkeyChallenges,
  passkeys,
  recoveryCodes,
  resolveSession,
  revokeSession,
  runMigrations,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  SESSION_TOUCH_MS,
  sessions,
  UserError,
  users,
} from "@tansuhq/core";
import { sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, describe, expect, it } from "vitest";
import { readMigrations } from "../src/migration-files.ts";
import { openDatabase } from "../src/sqlite.ts";

const coreMigrations = join(dirname(fileURLToPath(import.meta.url)), "../../core/migrations");

// A fast stand-in: the real hasher has its own tests.
const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};

const open: DatabaseAdapter[] = [];
afterEach(async () => {
  for (const adapter of open.splice(0)) await adapter.close();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tansu-accounts-"));
  const adapter = openDatabase(join(dir, "tansu.sqlite"));
  open.push(adapter);
  await runMigrations(adapter, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrations) }], {
    backupDir: join(dir, "backups"),
  });
  return adapter;
}

const PASSWORD = "fifteen chars ok";
const at = (iso: string) => new Date(iso);

describe("readMigrations", () => {
  it("reads .sql files in name order and ignores the rest", () => {
    const dir = mkdtempSync(join(tmpdir(), "tansu-migration-files-"));
    writeFileSync(join(dir, "0002_b.sql"), "B");
    writeFileSync(join(dir, "0001_a.sql"), "A");
    writeFileSync(join(dir, "README.txt"), "x");
    expect(readMigrations(dir)).toEqual([
      { id: "0001_a", sql: "A" },
      { id: "0002_b", sql: "B" },
    ]);
  });
});

describe("the core's account tables", () => {
  it("match their Drizzle definitions", async () => {
    const adapter = await setup();
    for (const table of [users, sessions, passkeys, passkeyChallenges, recoveryCodes, loginTickets, apiTokens]) {
      const config = getTableConfig(table);
      const columns = await adapter.db.all<{ name: string; notnull: number; pk: number }>(
        sql`SELECT name, "notnull", pk FROM pragma_table_info(${config.name})`,
      );
      expect(columns.map((c) => c.name).sort()).toEqual(config.columns.map((c) => c.name).sort());
      for (const column of config.columns) {
        const actual = columns.find((c) => c.name === column.name);
        expect(Boolean(actual?.notnull || actual?.pk), `${config.name}.${column.name}`).toBe(
          column.notNull || column.primary,
        );
      }
    }
  });

  it("drop a user's passkeys and challenges with the user", async () => {
    for (const table of [passkeys, passkeyChallenges, recoveryCodes, loginTickets, apiTokens]) {
      const [key] = getTableConfig(table).foreignKeys;
      expect(key?.reference().foreignTable).toBe(users);
      expect(key?.onDelete).toBe("cascade");
    }
    const adapter = await setup();
    await adapter.exec(
      "INSERT INTO _tansu_users (username, password_hash, role, created_at, updated_at) VALUES ('x', 'h', 'viewer', 't', 't')",
    );
    await adapter.exec(
      "INSERT INTO _tansu_passkeys (id, user_id, public_key, counter, transports, name, created_at) VALUES ('k', 1, 'pk', 0, '[]', 'n', 't')",
    );
    await adapter.exec("DELETE FROM _tansu_users");
    expect(await adapter.db.all(sql`SELECT id FROM _tansu_passkeys`)).toEqual([]);
  });

  it("refuse a role outside admin, editor and viewer", async () => {
    const adapter = await setup();
    await expect(
      adapter.exec(
        "INSERT INTO _tansu_users (username, password_hash, role, created_at, updated_at) VALUES ('x', 'h', 'owner', 't', 't')",
      ),
    ).rejects.toThrow();
  });
});

describe("users", () => {
  it("creates a user with a hashed password and finds it ignoring case", async () => {
    const { db } = await setup();
    const user = await createUser(db, hasher, { username: "  Alice ", password: PASSWORD, role: "admin" });
    expect(user).toEqual({ id: 1, username: "Alice", role: "admin" });
    expect(await findUser(db, "alice")).toEqual({ ...user, passwordHash: `plain:${PASSWORD}`, disabled: false });
    expect(await findUser(db, "bob")).toBeNull();
    expect(await countUsers(db)).toBe(1);
  });

  it("refuses a taken username, a bad username, a short password and an unknown role", async () => {
    const { db } = await setup();
    await createUser(db, hasher, { username: "alice", password: PASSWORD, role: "viewer" });
    const code = (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (error: unknown) => (error instanceof UserError ? error.code : error),
      );
    expect(await code(createUser(db, hasher, { username: "ALICE", password: PASSWORD, role: "viewer" }))).toBe(
      "username_taken",
    );
    expect(await code(createUser(db, hasher, { username: " ", password: PASSWORD, role: "viewer" }))).toBe(
      "invalid_username",
    );
    expect(await code(createUser(db, hasher, { username: "a\u0007b", password: PASSWORD, role: "viewer" }))).toBe(
      "invalid_username",
    );
    expect(await code(createUser(db, hasher, { username: "bob", password: "short", role: "viewer" }))).toBe(
      "invalid_password",
    );
    expect(await code(createUser(db, hasher, { username: "bob", password: PASSWORD, role: "owner" as "admin" }))).toBe(
      "invalid_role",
    );
  });
});

describe("sessions", () => {
  async function withUser() {
    const adapter = await setup();
    const user = await createUser(adapter.db, hasher, { username: "alice", password: PASSWORD, role: "editor" });
    return { db: adapter.db, user };
  }

  it("stores only the hash of a 256-bit token and resolves the token to its user", async () => {
    const { db, user } = await withUser();
    const now = at("2026-01-01T00:00:00.000Z");
    const { token, expiresAt } = await createSession(db, user.id, now);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresAt.getTime() - now.getTime()).toBe(SESSION_ABSOLUTE_MS);
    const rows = await db.select().from(sessions).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.idHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(await resolveSession(db, token, now)).toEqual(user);
  });

  it("answers null for an unknown or malformed token", async () => {
    const { db } = await withUser();
    expect(await resolveSession(db, "A".repeat(43))).toBeNull();
    expect(await resolveSession(db, "not a token")).toBeNull();
    await revokeSession(db, "not a token");
  });

  it("expires after the idle time, and touches last_seen at most once a minute", async () => {
    const { db, user } = await withUser();
    const start = at("2026-01-01T00:00:00.000Z").getTime();
    const { token } = await createSession(db, user.id, new Date(start));
    const lastSeen = async () => (await db.select().from(sessions).get())?.lastSeenAt;

    await resolveSession(db, token, new Date(start + SESSION_TOUCH_MS - 1));
    expect(await lastSeen()).toBe("2026-01-01T00:00:00.000Z");
    const touched = new Date(start + SESSION_TOUCH_MS);
    await resolveSession(db, token, touched);
    expect(await lastSeen()).toBe(touched.toISOString());

    expect(await resolveSession(db, token, new Date(touched.getTime() + SESSION_IDLE_MS - 1))).toEqual(user);
    const later = new Date(touched.getTime() + SESSION_IDLE_MS - 1 + SESSION_IDLE_MS);
    expect(await resolveSession(db, token, later)).toBeNull();
    expect(await db.select().from(sessions).all()).toEqual([]);
  });

  it("expires at the absolute limit even when active", async () => {
    const { db, user } = await withUser();
    const start = at("2026-01-01T00:00:00.000Z").getTime();
    const { token } = await createSession(db, user.id, new Date(start));
    const day = 24 * 60 * 60 * 1000;
    let t = start;
    while (t + day < start + SESSION_ABSOLUTE_MS) {
      t += day;
      expect(await resolveSession(db, token, new Date(t))).toEqual(user);
    }
    expect(await resolveSession(db, token, new Date(start + SESSION_ABSOLUTE_MS))).toBeNull();
  });

  it("revokes one session on logout and every session on a password change", async () => {
    const { db, user } = await withUser();
    const a = await createSession(db, user.id);
    const b = await createSession(db, user.id);
    const c = await createSession(db, user.id);
    await revokeSession(db, a.token);
    expect(await resolveSession(db, a.token)).toBeNull();
    expect(await resolveSession(db, b.token)).toEqual(user);

    await changePassword(db, hasher, user.id, "another fifteen chars");
    expect(await resolveSession(db, b.token)).toBeNull();
    expect(await resolveSession(db, c.token)).toBeNull();
    expect((await findUser(db, "alice"))?.passwordHash).toBe("plain:another fifteen chars");
    await expect(changePassword(db, hasher, user.id, "short")).rejects.toThrow(UserError);
    await expect(changePassword(db, hasher, 999, "another fifteen chars")).rejects.toThrow("no such user");
  });

  it("are cleared away once ended, when another one starts", async () => {
    const { db, user } = await withUser();
    const start = Date.parse("2026-01-01T00:00:00Z");
    await createSession(db, user.id, new Date(start));
    await createSession(db, user.id, new Date(start + SESSION_IDLE_MS - 1000));
    expect(await db.$count(sessions)).toBe(2);
    await createSession(db, user.id, new Date(start + SESSION_IDLE_MS));
    expect(await db.$count(sessions)).toBe(2);
  });

  it("go with their user", async () => {
    const { db, user } = await withUser();
    const { token } = await createSession(db, user.id);
    await db.run(sql`DELETE FROM _tansu_users WHERE id = ${user.id}`);
    expect(await resolveSession(db, token)).toBeNull();
    expect(await db.select().from(sessions).all()).toEqual([]);
  });
});
