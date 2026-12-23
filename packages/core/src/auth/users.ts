import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../database.ts";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, type PasswordHasher } from "./password.ts";
import { apiTokens, invites, ROLES, type Role, sessions, users } from "./schema.ts";
import { clearSecondFactor } from "./totp.ts";

export type User = { id: number; username: string; role: Role };

/** A username: trimmed, 1 to 64 characters, no control characters. Unique ignoring ASCII case. */
export const UsernameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}]+$/u, "no control characters");

export const PasswordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);
export const RoleSchema = z.enum(ROLES);

export class UserError extends Error {
  constructor(
    readonly code:
      | "username_taken"
      | "invalid_username"
      | "invalid_password"
      | "invalid_role"
      | "no_such_user"
      | "last_admin"
      | "invalid_invite",
    message: string,
  ) {
    super(message);
    this.name = "UserError";
  }
}

const RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 };

/** True when `role` grants at least what `needed` grants. */
export function hasRole(role: Role, needed: Role): boolean {
  return RANK[role] >= RANK[needed];
}

function validPassword(password: string): string {
  const parsed = PasswordSchema.safeParse(password);
  if (!parsed.success)
    throw new UserError(
      "invalid_password",
      `a password has ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`,
    );
  return parsed.data;
}

export async function createUser(
  db: Database,
  hasher: PasswordHasher,
  input: { username: string; password: string; role: Role },
  now: () => Date = () => new Date(),
): Promise<User> {
  const username = UsernameSchema.safeParse(input.username);
  if (!username.success) throw new UserError("invalid_username", "a username has 1 to 64 characters");
  const role = RoleSchema.safeParse(input.role);
  if (!role.success) throw new UserError("invalid_role", "the role is admin, editor or viewer");
  const passwordHash = await hasher.hash(validPassword(input.password));
  if (await findUser(db, username.data)) throw new UserError("username_taken", "that username is taken");
  const stamp = now().toISOString();
  const row = await db
    .insert(users)
    .values({ username: username.data, passwordHash, role: role.data, createdAt: stamp, updatedAt: stamp })
    .returning({ id: users.id, username: users.username, role: users.role })
    .get();
  return row;
}

/** The user with this username, compared ignoring ASCII case, with the stored hash. */
export async function findUser(
  db: Database,
  username: string,
): Promise<(User & { passwordHash: string; disabled: boolean }) | null> {
  const row = await db
    .select({
      id: users.id,
      username: users.username,
      role: users.role,
      passwordHash: users.passwordHash,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(eq(users.username, username.trim()))
    .get();
  if (!row) return null;
  const { disabledAt, ...user } = row;
  return { ...user, disabled: disabledAt !== null };
}

/** The user with this id, whether disabled, or null. */
export async function findUserById(db: Database, id: number): Promise<(User & { disabled: boolean }) | null> {
  const row = await db
    .select({ id: users.id, username: users.username, role: users.role, disabledAt: users.disabledAt })
    .from(users)
    .where(eq(users.id, id))
    .get();
  if (!row) return null;
  const { disabledAt, ...user } = row;
  return { ...user, disabled: disabledAt !== null };
}

export async function countUsers(db: Database): Promise<number> {
  return (await db.$count(users)) as number;
}

/** Withdraws the invites this user made that nobody has used yet. */
export async function withdrawInvites(db: Database, userId: number): Promise<void> {
  await db.delete(invites).where(and(eq(invites.createdBy, userId), isNull(invites.usedAt)));
}

/**
 * Sets a new password, and ends what whoever knew the old one may have left:
 * every session, API token and unused invite of the user, the caller's
 * session included.
 */
export async function changePassword(
  db: Database,
  hasher: PasswordHasher,
  userId: number,
  password: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  const passwordHash = await hasher.hash(validPassword(password));
  const updated = await db
    .update(users)
    .set({ passwordHash, updatedAt: now().toISOString() })
    .where(eq(users.id, userId))
    .returning({ id: users.id })
    .all();
  if (!updated.length) throw new UserError("no_such_user", "no such user");
  await db.delete(sessions).where(eq(sessions.userId, userId));
  await db.delete(apiTokens).where(eq(apiTokens.userId, userId));
  await withdrawInvites(db, userId);
}

/**
 * The recovery for a lost password (docs/security-model.md): a new random
 * password, returned to show once, and no second factor, so the password
 * alone signs in. Every session and API token of the user is
 * revoked. Run from the host,
 * whose possession is the recovery factor.
 */
export async function resetPassword(
  db: Database,
  hasher: PasswordHasher,
  username: string,
  now: () => Date = () => new Date(),
): Promise<string> {
  const user = await findUser(db, username);
  if (!user) throw new UserError("no_such_user", "no such user");
  // 24 characters of a 32-letter alphabet, 5 random bits each: 120 bits.
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  const password = [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => alphabet[byte & 31]).join("");
  await changePassword(db, hasher, user.id, password, now);
  await clearSecondFactor(db, user.id);
  return password;
}
