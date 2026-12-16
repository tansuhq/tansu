import { and, count, eq, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import type { Database } from "../database.ts";
import { sha256Hex } from "../migrations.ts";
import { loginTickets, recoveryCodes, users } from "./schema.ts";
import { newSessionToken } from "./sessions.ts";
import type { User } from "./users.ts";

// TOTP as a second factor (M2-04, RFC 6238 over RFC 4226's HOTP with
// HMAC-SHA-1, 6 digits, 30-second steps: what every authenticator app reads
// from an otpauth:// QR code). The cryptography is WebCrypto's HMAC; the rest
// is the RFCs' arithmetic.

export const TOTP_PERIOD_S = 30;
export const TOTP_DIGITS = 6;
/** Steps accepted either side of the current one, for clock drift. */
export const TOTP_DRIFT_STEPS = 1;
export const RECOVERY_CODE_COUNT = 10;
/** Between the password and the code, the login ticket is good this long. */
export const LOGIN_TICKET_TTL_MS = 5 * 60 * 1000;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32, upper case, no padding. */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32, ignoring case, spaces and padding; null when a character is not base32. */
export function base32Decode(text: string): Uint8Array | null {
  const clean = text.replace(/[\s=]/g, "").toUpperCase();
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

/** RFC 4226 HOTP: the `digits`-digit code for `counter`. */
export async function hotp(secret: Uint8Array, counter: number, digits = TOTP_DIGITS): Promise<string> {
  const message = new Uint8Array(8);
  const view = new DataView(message.buffer);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(secret), { name: "HMAC", hash: "SHA-1" }, false, [
    "sign",
  ]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((mac[offset] ?? 0) & 0x7f) << 24) |
    ((mac[offset + 1] ?? 0) << 16) |
    ((mac[offset + 2] ?? 0) << 8) |
    (mac[offset + 3] ?? 0);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The RFC 6238 time step `now` falls in. */
export const totpStep = (now: Date, period = TOTP_PERIOD_S): number => Math.floor(now.getTime() / 1000 / period);

/** The link an authenticator app reads from the QR code. */
export function otpauthUri(secret: string, account: string, issuer = "Tansu"): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const query = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_S),
  });
  return `otpauth://totp/${label}?${query}`;
}

/**
 * The step among now ± drift whose code is `code`, or null. Every candidate
 * is computed and compared, so the time taken does not say which matched.
 */
export async function matchingStep(secret: Uint8Array, code: string, now: Date): Promise<number | null> {
  const current = totpStep(now);
  let found: number | null = null;
  for (let delta = -TOTP_DRIFT_STEPS; delta <= TOTP_DRIFT_STEPS; delta++) {
    const expected = await hotp(secret, current + delta);
    let diff = expected.length ^ code.length;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (code.charCodeAt(i) || 0);
    if (diff === 0 && found === null) found = current + delta;
  }
  return found;
}

export type TotpErrorCode = "totp_enabled" | "totp_not_started" | "totp_not_enabled" | "invalid_code";

export class TotpError extends Error {
  constructor(
    readonly code: TotpErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TotpError";
  }
}

async function totpRow(db: Database, userId: number) {
  return db
    .select({ secret: users.totpSecret, enabledAt: users.totpEnabledAt, lastStep: users.totpLastStep })
    .from(users)
    .where(eq(users.id, userId))
    .get();
}

export type TotpStatus = { enabled: boolean; recoveryCodesLeft: number };

export async function totpStatus(db: Database, userId: number): Promise<TotpStatus> {
  const row = await totpRow(db, userId);
  const left = await db
    .select({ n: count() })
    .from(recoveryCodes)
    .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)))
    .get();
  return { enabled: Boolean(row?.enabledAt), recoveryCodesLeft: left?.n ?? 0 };
}

/** True when `userId` must give a code after the password. */
export async function totpEnabled(db: Database, userId: number): Promise<boolean> {
  return Boolean((await totpRow(db, userId))?.enabledAt);
}

/**
 * Starts enrolment: a new 160-bit secret, kept but not yet in force, and
 * the otpauth link for the QR code. Starting again replaces it.
 */
export async function startTotp(db: Database, user: User): Promise<{ secret: string; uri: string }> {
  const secret = base32Encode(crypto.getRandomValues(new Uint8Array(20)));
  const updated = await db
    .update(users)
    .set({ totpSecret: secret, totpLastStep: null })
    .where(and(eq(users.id, user.id), isNull(users.totpEnabledAt)))
    .returning({ id: users.id })
    .all();
  if (updated.length === 0) throw new TotpError("totp_enabled", "TOTP is already on; turn it off first");
  return { secret, uri: otpauthUri(secret, user.username) };
}

/** Accepts `code` for the current step at most once: the step must be after the last one used. */
async function acceptTotp(db: Database, userId: number, secret: string, code: string, now: Date): Promise<boolean> {
  const bytes = base32Decode(secret);
  if (!bytes || !/^\d{6}$/.test(code)) return false;
  const step = await matchingStep(bytes, code, now);
  if (step === null) return false;
  const taken = await db
    .update(users)
    .set({ totpLastStep: step })
    .where(and(eq(users.id, userId), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))))
    .returning({ id: users.id })
    .all();
  return taken.length > 0;
}

/** Ten codes of 10 base32 characters (50 bits), shown as XXXXX-XXXXX. */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const chars = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => ALPHABET[b & 31]).join("");
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
}

const normalCode = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();

/** Turns TOTP on once `code` proves the app has the secret; returns the recovery codes, shown once. */
export async function confirmTotp(
  db: Database,
  userId: number,
  code: string,
  now: Date = new Date(),
): Promise<string[]> {
  const row = await totpRow(db, userId);
  if (row?.enabledAt) throw new TotpError("totp_enabled", "TOTP is already on");
  if (!row?.secret) throw new TotpError("totp_not_started", "start enrolment first");
  if (!(await acceptTotp(db, userId, row.secret, code.trim(), now)))
    throw new TotpError("invalid_code", "the code is not valid");
  const codes = newRecoveryCodes();
  await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
  await db
    .insert(recoveryCodes)
    .values(await Promise.all(codes.map(async (c) => ({ codeHash: await sha256Hex(normalCode(c)), userId }))));
  await db
    .update(users)
    .set({ totpEnabledAt: now.toISOString() })
    .where(and(eq(users.id, userId), isNotNull(users.totpSecret)));
  return codes;
}

/**
 * Checks a second factor for a user with TOTP on: a 6-digit code not used
 * before, or an unused recovery code, which is then spent.
 */
export async function verifySecondFactor(
  db: Database,
  userId: number,
  code: string,
  now: Date = new Date(),
): Promise<boolean> {
  const row = await totpRow(db, userId);
  if (!row?.enabledAt || !row.secret) return false;
  const given = code.trim();
  if (/^\d{6}$/.test(given)) return acceptTotp(db, userId, row.secret, given, now);
  const normal = normalCode(given);
  if (!/^[A-Z2-7]{10}$/.test(normal)) return false;
  const spent = await db
    .update(recoveryCodes)
    .set({ usedAt: now.toISOString() })
    .where(
      and(
        eq(recoveryCodes.codeHash, await sha256Hex(normal)),
        eq(recoveryCodes.userId, userId),
        isNull(recoveryCodes.usedAt),
      ),
    )
    .returning({ userId: recoveryCodes.userId })
    .all();
  return spent.length > 0;
}

/** Drops the secret and the recovery codes: the password alone signs in again. */
export async function clearSecondFactor(db: Database, userId: number): Promise<void> {
  await db.update(users).set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null }).where(eq(users.id, userId));
  await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
}

/** Turns TOTP off after a valid code or recovery code. */
export async function disableTotp(db: Database, userId: number, code: string, now: Date = new Date()): Promise<void> {
  if (!(await totpEnabled(db, userId))) throw new TotpError("totp_not_enabled", "TOTP is not on");
  if (!(await verifySecondFactor(db, userId, code, now))) throw new TotpError("invalid_code", "the code is not valid");
  await clearSecondFactor(db, userId);
}

/** After a correct password with TOTP on: a ticket that names the user for the code step. */
export async function createLoginTicket(db: Database, userId: number, now: Date = new Date()): Promise<string> {
  await db.delete(loginTickets).where(lte(loginTickets.expiresAt, now.toISOString()));
  const ticket = newSessionToken();
  await db.insert(loginTickets).values({
    ticketHash: await sha256Hex(ticket),
    userId,
    expiresAt: new Date(now.getTime() + LOGIN_TICKET_TTL_MS).toISOString(),
  });
  return ticket;
}

/** The user a live ticket names, or null. The ticket stays until `dropLoginTicket`, so a mistyped code can be retried. */
export async function ticketUser(db: Database, ticket: string, now: Date = new Date()): Promise<number | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) return null;
  const row = await db
    .select({ userId: loginTickets.userId, expiresAt: loginTickets.expiresAt })
    .from(loginTickets)
    .where(eq(loginTickets.ticketHash, await sha256Hex(ticket)))
    .get();
  return row && Date.parse(row.expiresAt) > now.getTime() ? row.userId : null;
}

export async function dropLoginTicket(db: Database, ticket: string): Promise<void> {
  await db.delete(loginTickets).where(eq(loginTickets.ticketHash, await sha256Hex(ticket)));
}
