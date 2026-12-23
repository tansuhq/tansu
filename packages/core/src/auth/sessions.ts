import { and, eq, isNull, lte, or } from "drizzle-orm";
import type { Database } from "../database.ts";
import { sha256Hex } from "../migrations.ts";
import { sessions, users } from "./schema.ts";
import type { User } from "./users.ts";

/** A session ends after this long without a request... */
export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
/** ...and this long after login, whatever the activity. */
export const SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
/** `last_seen_at` is written at most this often, not on every request. */
export const SESSION_TOUCH_MS = 60 * 1000;

/** The cookie's name: `__Host-` needs `Secure`, so only over https. */
export const sessionCookieName = (secure: boolean) => (secure ? "__Host-tansu_session" : "tansu_session");

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** 256 random bits, base64url: the value of the cookie. */
export function newSessionToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Starts a session, and clears away the ones that ended without being used again. */
export async function createSession(
  db: Database,
  userId: number,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const token = newSessionToken();
  const expiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MS);
  const stamp = now.toISOString();
  const idle = new Date(now.getTime() - SESSION_IDLE_MS).toISOString();
  await db.delete(sessions).where(or(lte(sessions.expiresAt, stamp), lte(sessions.lastSeenAt, idle)));
  await db.insert(sessions).values({
    idHash: await sha256Hex(token),
    userId,
    createdAt: stamp,
    lastSeenAt: stamp,
    expiresAt: expiresAt.toISOString(),
  });
  return { token, expiresAt };
}

/**
 * The user a session token belongs to, or null when the token is unknown,
 * malformed, idle too long or past its absolute expiry. An expired session
 * is deleted.
 */
export async function resolveSession(db: Database, token: string, now: Date = new Date()): Promise<User | null> {
  if (!TOKEN.test(token)) return null;
  const idHash = await sha256Hex(token);
  const row = await db
    .select({
      id: users.id,
      username: users.username,
      role: users.role,
      lastSeenAt: sessions.lastSeenAt,
      expiresAt: sessions.expiresAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.idHash, idHash), isNull(users.disabledAt)))
    .get();
  if (!row) return null;
  const at = now.getTime();
  const lastSeen = Date.parse(row.lastSeenAt);
  if (at >= Date.parse(row.expiresAt) || at - lastSeen >= SESSION_IDLE_MS) {
    await db.delete(sessions).where(eq(sessions.idHash, idHash));
    return null;
  }
  if (at - lastSeen >= SESSION_TOUCH_MS)
    await db.update(sessions).set({ lastSeenAt: now.toISOString() }).where(eq(sessions.idHash, idHash));
  return { id: row.id, username: row.username, role: row.role };
}

export async function revokeSession(db: Database, token: string): Promise<void> {
  if (!TOKEN.test(token)) return;
  await db.delete(sessions).where(eq(sessions.idHash, await sha256Hex(token)));
}
