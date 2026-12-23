import { and, count, eq, gt, isNull, lte, ne, sql } from "drizzle-orm";
import type { Database } from "../database.ts";
import { sha256Hex } from "../migrations.ts";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, type PasswordHasher } from "./password.ts";
import { invites, type Role, sessions, users } from "./schema.ts";
import { newSessionToken } from "./sessions.ts";
import { PasswordSchema, RoleSchema, type User, UserError, UsernameSchema, withdrawInvites } from "./users.ts";

// What an admin does to other accounts (M2-02, docs/security-model.md):
// list them, invite by a one-time link, change a role, disable and enable.
// The instance always keeps one enabled admin.

/** An invite link works this long. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type ListedUser = User & { disabled: boolean; createdAt: string };

export async function listUsers(db: Database): Promise<ListedUser[]> {
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      role: users.role,
      disabledAt: users.disabledAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(users.id)
    .all();
  return rows.map(({ disabledAt, ...row }) => ({ ...row, disabled: disabledAt !== null }));
}

async function enabledAdminsBesides(db: Database, userId: number): Promise<number> {
  const row = await db
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.disabledAt), ne(users.id, userId)))
    .get();
  return row?.n ?? 0;
}

// One change at a time in this process, so two requests cannot each see the
// other admin and both step down.
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(run: () => Promise<T>): Promise<T> => {
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
};

/**
 * Changes a user's role, disables or enables them. Either change revokes
 * their sessions, and an admin who stops being one leaves no invite behind.
 * The last enabled admin cannot be demoted or disabled.
 */
export function updateUser(
  db: Database,
  userId: number,
  change: { role?: Role | undefined; disabled?: boolean | undefined },
  now: () => Date = () => new Date(),
): Promise<ListedUser> {
  return serial(async () => {
    if (change.role !== undefined && !RoleSchema.safeParse(change.role).success)
      throw new UserError("invalid_role", "the role is admin, editor or viewer");
    const current = (await listUsers(db)).find((user) => user.id === userId);
    if (!current) throw new UserError("no_such_user", "no such user");
    const role = change.role ?? current.role;
    const disabled = change.disabled ?? current.disabled;
    if (role === current.role && disabled === current.disabled) return current;
    const losesAdmin = current.role === "admin" && !current.disabled && (role !== "admin" || disabled);
    if (losesAdmin && (await enabledAdminsBesides(db, userId)) === 0)
      throw new UserError("last_admin", "the instance needs at least one enabled admin");
    const stamp = now().toISOString();
    await db
      .update(users)
      .set({ role, disabledAt: disabled ? (current.disabled ? undefined : stamp) : null, updatedAt: stamp })
      .where(eq(users.id, userId));
    await db.delete(sessions).where(eq(sessions.userId, userId));
    if (losesAdmin) await withdrawInvites(db, userId);
    return { ...current, role, disabled };
  });
}

/** A one-time invite for `role`; the token goes in the link and is stored only as a hash. */
export async function createInvite(
  db: Database,
  input: { role: Role; createdBy: number },
  now: () => Date = () => new Date(),
): Promise<{ token: string; role: Role; expiresAt: string }> {
  if (!RoleSchema.safeParse(input.role).success)
    throw new UserError("invalid_role", "the role is admin, editor or viewer");
  const token = newSessionToken();
  const at = now();
  const expiresAt = new Date(at.getTime() + INVITE_TTL_MS).toISOString();
  await db.delete(invites).where(lte(invites.expiresAt, at.toISOString()));
  await db.insert(invites).values({
    tokenHash: await sha256Hex(token),
    role: input.role,
    createdBy: input.createdBy,
    createdAt: at.toISOString(),
    expiresAt,
  });
  return { token, role: input.role, expiresAt };
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The role an unused, unexpired invite grants, or null. Reads only. */
export async function inviteRole(db: Database, token: string, now: Date = new Date()): Promise<Role | null> {
  if (!TOKEN.test(token)) return null;
  const row = await db
    .select({ role: invites.role })
    .from(invites)
    .where(
      and(
        eq(invites.tokenHash, await sha256Hex(token)),
        isNull(invites.usedAt),
        gt(invites.expiresAt, now.toISOString()),
      ),
    )
    .get();
  return row?.role ?? null;
}

/**
 * Creates the invited user and spends the invite. A bad username or
 * password, or a taken name, leaves the invite valid.
 */
export function acceptInvite(
  db: Database,
  hasher: PasswordHasher,
  input: { token: string; username: string; password: string },
  now: () => Date = () => new Date(),
): Promise<User> {
  return serial(async () => {
    const username = UsernameSchema.safeParse(input.username);
    if (!username.success) throw new UserError("invalid_username", "a username has 1 to 64 characters");
    const password = PasswordSchema.safeParse(input.password);
    if (!password.success)
      throw new UserError(
        "invalid_password",
        `a password has ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`,
      );
    // Before the hash, which is slow on purpose: anyone can call this.
    if (!(await inviteRole(db, input.token, now())))
      throw new UserError("invalid_invite", "this invite is not valid any more");
    const passwordHash = await hasher.hash(password.data);
    const tokenHash = await sha256Hex(input.token);
    const stamp = now().toISOString();
    // One statement creates the user only while the invite is valid and the
    // name free. Not a transaction: the node:sqlite driver is synchronous and
    // commits before an async callback ends. The queue keeps this process's
    // accepts apart; the server is one process.
    const created = (await db.get(sql`
      INSERT INTO _tansu_users (username, password_hash, role, created_at, updated_at)
      SELECT ${username.data}, ${passwordHash}, role, ${stamp}, ${stamp}
      FROM _tansu_invites
      WHERE token_hash = ${tokenHash} AND used_at IS NULL AND expires_at > ${stamp}
        AND NOT EXISTS (SELECT 1 FROM _tansu_users WHERE username = ${username.data})
      RETURNING id, username, role`)) as User | undefined;
    if (!created) {
      const valid = await inviteRole(db, input.token, new Date(stamp));
      throw valid
        ? new UserError("username_taken", "that username is taken")
        : new UserError("invalid_invite", "this invite is not valid any more");
    }
    await db.update(invites).set({ usedAt: stamp }).where(eq(invites.tokenHash, tokenHash));
    return { id: created.id, username: created.username, role: created.role };
  });
}
