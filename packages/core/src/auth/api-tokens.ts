import { and, asc, eq, isNull } from "drizzle-orm";
import type { Database } from "../database.ts";
import { sha256Hex } from "../migrations.ts";
import { apiTokens, users } from "./schema.ts";
import { newSessionToken, SESSION_TOUCH_MS } from "./sessions.ts";
import type { User } from "./users.ts";

// API tokens (ADR 0011): what an AI assistant sends to `/mcp`. A token has
// its owner's view of the data, reads only, and opens nothing under `/api`,
// where only a session counts.

export const API_TOKENS_PER_USER = 20;
export const API_TOKEN_NAME_MAX_LENGTH = 64;
/** How long a token may last, in days; null is until it is revoked. */
export const API_TOKEN_DAYS = [30, 90, 365, null] as const;
export type ApiTokenDays = (typeof API_TOKEN_DAYS)[number];

const MCP_READ = "mcp:read";
/** Lets a secret scanner, or a person, recognise one that leaked. */
const PREFIX = "tansu_";
const TOKEN = /^tansu_[A-Za-z0-9_-]{43}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ListedApiToken = {
  id: number;
  name: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
};

export class ApiTokenError extends Error {
  readonly code: "invalid_name" | "invalid_days" | "too_many_tokens" | "no_such_token";
  constructor(code: ApiTokenError["code"], message: string) {
    super(message);
    this.name = "ApiTokenError";
    this.code = code;
  }
}

const listed = {
  id: apiTokens.id,
  name: apiTokens.name,
  createdAt: apiTokens.createdAt,
  expiresAt: apiTokens.expiresAt,
  lastUsedAt: apiTokens.lastUsedAt,
};

/** The user's tokens, oldest first, the expired ones included; never the token itself. */
export async function listApiTokens(db: Database, userId: number): Promise<ListedApiToken[]> {
  return db.select(listed).from(apiTokens).where(eq(apiTokens.userId, userId)).orderBy(asc(apiTokens.id)).all();
}

/** Makes a token and returns it: the only time it is known, since its hash is what stays. */
export async function createApiToken(
  db: Database,
  userId: number,
  input: { name: unknown; days: unknown },
  now: Date = new Date(),
): Promise<ListedApiToken & { token: string }> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 1 || name.length > API_TOKEN_NAME_MAX_LENGTH)
    throw new ApiTokenError("invalid_name", `a token's name is 1 to ${API_TOKEN_NAME_MAX_LENGTH} characters`);
  const days = API_TOKEN_DAYS.find((choice) => choice === input.days);
  if (days === undefined) throw new ApiTokenError("invalid_days", "a token lasts 30, 90 or 365 days, or null");
  if ((await db.$count(apiTokens, eq(apiTokens.userId, userId))) >= API_TOKENS_PER_USER)
    throw new ApiTokenError("too_many_tokens", `an account keeps at most ${API_TOKENS_PER_USER} tokens`);
  const token = `${PREFIX}${newSessionToken()}`;
  const row = await db
    .insert(apiTokens)
    .values({
      userId,
      name,
      tokenHash: await sha256Hex(token),
      scope: MCP_READ,
      createdAt: now.toISOString(),
      expiresAt: days === null ? null : new Date(now.getTime() + days * DAY_MS).toISOString(),
    })
    .returning(listed)
    .get();
  return { ...row, token };
}

export async function revokeApiToken(db: Database, userId: number, id: number): Promise<void> {
  // An id that is no number matches nothing.
  const removed = await db
    .delete(apiTokens)
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId)))
    .returning({ id: apiTokens.id })
    .all();
  if (removed.length === 0) throw new ApiTokenError("no_such_token", "no such token");
}

/**
 * The user an `/mcp` token belongs to, with the role they have now, or null
 * when the token is unknown, malformed, expired or its user is disabled.
 */
export async function resolveApiToken(db: Database, token: string, now: Date = new Date()): Promise<User | null> {
  if (!TOKEN.test(token)) return null;
  const row = await db
    .select({
      tokenId: apiTokens.id,
      expiresAt: apiTokens.expiresAt,
      lastUsedAt: apiTokens.lastUsedAt,
      id: users.id,
      username: users.username,
      role: users.role,
    })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(
      and(eq(apiTokens.tokenHash, await sha256Hex(token)), eq(apiTokens.scope, MCP_READ), isNull(users.disabledAt)),
    )
    .get();
  if (!row || (row.expiresAt !== null && now.getTime() >= Date.parse(row.expiresAt))) return null;
  if (row.lastUsedAt === null || now.getTime() - Date.parse(row.lastUsedAt) >= SESSION_TOUCH_MS)
    await db.update(apiTokens).set({ lastUsedAt: now.toISOString() }).where(eq(apiTokens.id, row.tokenId));
  return { id: row.id, username: row.username, role: row.role };
}
