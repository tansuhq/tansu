import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  acceptInvite,
  CORE_MIGRATIONS_OWNER,
  createInvite,
  createSession,
  createUser,
  type DatabaseAdapter,
  findUser,
  INVITE_TTL_MS,
  inviteRole,
  invites,
  listUsers,
  type PasswordHasher,
  resolveSession,
  runMigrations,
  sessions,
  updateUser,
  users,
} from "@tansuhq/core";
import { sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, describe, expect, it } from "vitest";
import { readMigrations } from "../src/migration-files.ts";
import { openDatabase } from "../src/sqlite.ts";

const coreMigrations = join(dirname(fileURLToPath(import.meta.url)), "../../core/migrations");
const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};
const PASSWORD = "fifteen chars ok";
const T0 = new Date("2030-01-01T00:00:00Z");
const clock = (date: Date) => () => date;

const open: DatabaseAdapter[] = [];
afterEach(async () => {
  for (const adapter of open.splice(0)) await adapter.close();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tansu-user-admin-"));
  const adapter = openDatabase(join(dir, "tansu.sqlite"));
  open.push(adapter);
  await runMigrations(adapter, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrations) }], {
    backupDir: join(dir, "backups"),
  });
  const admin = await createUser(adapter.db, hasher, { username: "root", password: PASSWORD, role: "admin" });
  return { db: adapter.db, adapter, admin };
}

describe("the invites table", () => {
  it("matches its Drizzle definition", async () => {
    const { adapter } = await setup();
    const config = getTableConfig(invites);
    const columns = await adapter.db.all<{ name: string; notnull: number; pk: number }>(
      sql`SELECT name, "notnull", pk FROM pragma_table_info(${config.name})`,
    );
    expect(columns.map((c) => c.name).sort()).toEqual(config.columns.map((c) => c.name).sort());
    for (const column of config.columns) {
      const actual = columns.find((c) => c.name === column.name);
      expect(Boolean(actual?.notnull || actual?.pk), column.name).toBe(column.notNull || column.primary);
    }
    // Both tables that point at a user cascade from _tansu_users.
    for (const table of [invites, sessions]) {
      const [key] = getTableConfig(table).foreignKeys;
      expect(key?.reference().foreignTable).toBe(users);
      expect(key?.onDelete).toBe("cascade");
    }
  });
});

describe("listing and changing users", () => {
  it("lists every user with whether they are disabled", async () => {
    const { db } = await setup();
    await createUser(db, hasher, { username: "bea", password: PASSWORD, role: "viewer" });
    expect((await listUsers(db)).map(({ username, role, disabled }) => [username, role, disabled])).toEqual([
      ["root", "admin", false],
      ["bea", "viewer", false],
    ]);
  });

  it("changes a role and revokes the user's sessions", async () => {
    const { db } = await setup();
    const bea = await createUser(db, hasher, { username: "bea", password: PASSWORD, role: "viewer" });
    const { token } = await createSession(db, bea.id, T0);
    const changed = await updateUser(db, bea.id, { role: "editor" }, clock(T0));
    expect(changed.role).toBe("editor");
    expect(await resolveSession(db, token, T0)).toBeNull();
  });

  it("disables a user: no session resolves and the login knows; enabling brings them back", async () => {
    const { db } = await setup();
    const bea = await createUser(db, hasher, { username: "bea", password: PASSWORD, role: "editor" });
    const { token } = await createSession(db, bea.id, T0);
    expect((await updateUser(db, bea.id, { disabled: true }, clock(T0))).disabled).toBe(true);
    expect(await resolveSession(db, token, T0)).toBeNull();
    expect((await findUser(db, "bea"))?.disabled).toBe(true);
    const during = await createSession(db, bea.id, T0);
    expect(await resolveSession(db, during.token, T0)).toBeNull();
    await updateUser(db, bea.id, { disabled: false }, clock(T0));
    expect((await findUser(db, "bea"))?.disabled).toBe(false);
    // Enabling is a change too: what was opened while disabled stays closed.
    expect(await resolveSession(db, during.token, T0)).toBeNull();
    const after = await createSession(db, bea.id, T0);
    expect(await resolveSession(db, after.token, T0)).toMatchObject({ username: "bea" });
  });

  it("keeps one enabled admin", async () => {
    const { db, admin } = await setup();
    await expect(updateUser(db, admin.id, { role: "editor" })).rejects.toMatchObject({ code: "last_admin" });
    await expect(updateUser(db, admin.id, { disabled: true })).rejects.toMatchObject({ code: "last_admin" });
    const second = await createUser(db, hasher, { username: "two", password: PASSWORD, role: "admin" });
    await updateUser(db, second.id, { disabled: true });
    // A disabled admin does not count.
    await expect(updateUser(db, admin.id, { role: "viewer" })).rejects.toMatchObject({ code: "last_admin" });
    await updateUser(db, second.id, { disabled: false });
    expect((await updateUser(db, admin.id, { role: "viewer" })).role).toBe("viewer");
  });

  it("refuses two admins stepping down at once", async () => {
    const { db, admin } = await setup();
    const second = await createUser(db, hasher, { username: "two", password: PASSWORD, role: "admin" });
    const results = await Promise.allSettled([
      updateUser(db, admin.id, { role: "editor" }),
      updateUser(db, second.id, { role: "editor" }),
    ]);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("answers an unchanged request without writing, and refuses an unknown user or role", async () => {
    const { db, admin } = await setup();
    const { token } = await createSession(db, admin.id, T0);
    expect((await updateUser(db, admin.id, { role: "admin", disabled: false })).role).toBe("admin");
    expect(await resolveSession(db, token, T0)).not.toBeNull();
    await expect(updateUser(db, 999, { role: "viewer" })).rejects.toMatchObject({ code: "no_such_user" });
    await expect(updateUser(db, admin.id, { role: "owner" as never })).rejects.toMatchObject({ code: "invalid_role" });
  });
});

describe("invites", () => {
  it("make a user with the invite's role, once", async () => {
    const { db, admin } = await setup();
    const invite = await createInvite(db, { role: "editor", createdBy: admin.id }, clock(T0));
    expect(invite.expiresAt).toBe(new Date(T0.getTime() + INVITE_TTL_MS).toISOString());
    expect(await inviteRole(db, invite.token, T0)).toBe("editor");
    const user = await acceptInvite(
      db,
      hasher,
      { token: invite.token, username: "cleo", password: PASSWORD },
      clock(T0),
    );
    expect(user).toMatchObject({ username: "cleo", role: "editor" });
    expect(await inviteRole(db, invite.token, T0)).toBeNull();
    await expect(
      acceptInvite(db, hasher, { token: invite.token, username: "dan", password: PASSWORD }, clock(T0)),
    ).rejects.toMatchObject({ code: "invalid_invite" });
    // Only the hash is stored.
    const stored = await db.all<{ token_hash: string }>(sql`SELECT token_hash FROM _tansu_invites`);
    expect(stored[0]?.token_hash).not.toBe(invite.token);
  });

  it("expire", async () => {
    const { db, admin } = await setup();
    const invite = await createInvite(db, { role: "viewer", createdBy: admin.id }, clock(T0));
    const late = new Date(T0.getTime() + INVITE_TTL_MS);
    expect(await inviteRole(db, invite.token, late)).toBeNull();
    await expect(
      acceptInvite(db, hasher, { token: invite.token, username: "cleo", password: PASSWORD }, clock(late)),
    ).rejects.toMatchObject({ code: "invalid_invite" });
  });

  it("stay valid after a bad username or password, or a taken name", async () => {
    const { db, admin } = await setup();
    const invite = await createInvite(db, { role: "viewer", createdBy: admin.id }, clock(T0));
    const accept = (username: string, password: string) =>
      acceptInvite(db, hasher, { token: invite.token, username, password }, clock(T0));
    await expect(accept("", PASSWORD)).rejects.toMatchObject({ code: "invalid_username" });
    await expect(accept("cleo", "short")).rejects.toMatchObject({ code: "invalid_password" });
    await expect(accept("ROOT", PASSWORD)).rejects.toMatchObject({ code: "username_taken" });
    expect(await inviteRole(db, invite.token, T0)).toBe("viewer");
    expect((await accept("cleo", PASSWORD)).role).toBe("viewer");
  });

  it("refuse a malformed token and an unknown role", async () => {
    const { db, admin } = await setup();
    expect(await inviteRole(db, "not a token")).toBeNull();
    await expect(
      acceptInvite(db, hasher, { token: "x".repeat(43), username: "cleo", password: PASSWORD }),
    ).rejects.toMatchObject({ code: "invalid_invite" });
    await expect(
      acceptInvite(db, hasher, { token: "bad", username: "cleo", password: PASSWORD }),
    ).rejects.toMatchObject({ code: "invalid_invite" });
    await expect(createInvite(db, { role: "owner" as never, createdBy: admin.id })).rejects.toMatchObject({
      code: "invalid_role",
    });
  });
});
