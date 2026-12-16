import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { and, asc, count, eq, isNull, lte } from "drizzle-orm";
import type { Database } from "../database.ts";
import { sha256Hex } from "../migrations.ts";
import { passkeyChallenges, passkeys, users } from "./schema.ts";
import type { User } from "./users.ts";

// Passkeys (M2-03, ADR 0011, docs/security-model.md): a signed-in user
// registers WebAuthn credentials and signs in with one instead of a
// password. The relying party is TANSU_PUBLIC_URL; without it, passkeys are
// off. The ceremonies' cryptography is @simplewebauthn/server's.

/** A ceremony's challenge is good this long, and once. */
export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** At most this many challenges wait at once, across every client. */
export const PASSKEY_MAX_CHALLENGES = 10_000;
/** A user keeps at most this many passkeys. */
export const PASSKEYS_PER_USER = 20;
export const PASSKEY_NAME_MAX_LENGTH = 64;

export type RelyingParty = { id: string; origin: string; name: string };
export type PasskeyAvailability =
  { enabled: true; rp: RelyingParty } | { enabled: false; reason: "no_public_url" | "insecure_origin" };

/**
 * The relying party for `publicUrl` (TANSU_PUBLIC_URL). Browsers offer
 * WebAuthn only in a secure context and refuse an IP address as the rp id,
 * so it needs https and a domain name, or plain http on localhost.
 */
export function passkeyAvailability(publicUrl: string | null | undefined): PasskeyAvailability {
  if (!publicUrl) return { enabled: false, reason: "no_public_url" };
  const url = new URL(publicUrl);
  const local = url.hostname === "localhost" || url.hostname.endsWith(".localhost");
  const address = /^[\d.]+$/.test(url.hostname) || url.hostname.startsWith("[");
  if (address || (url.protocol !== "https:" && !local)) return { enabled: false, reason: "insecure_origin" };
  return { enabled: true, rp: { id: url.hostname, origin: url.origin, name: "Tansu" } };
}

export type PasskeyErrorCode =
  | "invalid_passkey"
  | "invalid_name"
  | "too_many_passkeys"
  | "passkey_exists"
  | "no_such_passkey"
  | "too_many_challenges";

export class PasskeyError extends Error {
  constructor(
    readonly code: PasskeyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PasskeyError";
  }
}

export type ListedPasskey = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

export async function listPasskeys(db: Database, userId: number): Promise<ListedPasskey[]> {
  return db
    .select({ id: passkeys.id, name: passkeys.name, createdAt: passkeys.createdAt, lastUsedAt: passkeys.lastUsedAt })
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .orderBy(asc(passkeys.createdAt), asc(passkeys.id))
    .all();
}

/** A passkey's name, trimmed: 1 to 64 characters. */
export function passkeyName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length < 1 || name.length > PASSKEY_NAME_MAX_LENGTH)
    throw new PasskeyError("invalid_name", `a passkey's name is 1 to ${PASSKEY_NAME_MAX_LENGTH} characters`);
  return name;
}

export async function renamePasskey(db: Database, userId: number, id: string, name: unknown): Promise<void> {
  const changed = await db
    .update(passkeys)
    .set({ name: passkeyName(name) })
    .where(and(eq(passkeys.id, id), eq(passkeys.userId, userId)))
    .returning({ id: passkeys.id })
    .all();
  if (changed.length === 0) throw new PasskeyError("no_such_passkey", "no such passkey");
}

export async function removePasskey(db: Database, userId: number, id: string): Promise<void> {
  const removed = await db
    .delete(passkeys)
    .where(and(eq(passkeys.id, id), eq(passkeys.userId, userId)))
    .returning({ id: passkeys.id })
    .all();
  if (removed.length === 0) throw new PasskeyError("no_such_passkey", "no such passkey");
}

type Purpose = (typeof passkeyChallenges.$inferSelect)["purpose"];

/** Stores the hash of `challenge`, after dropping the expired ones. */
async function keepChallenge(
  db: Database,
  challenge: string,
  purpose: Purpose,
  userId: number | null,
  now: Date,
): Promise<void> {
  await db.delete(passkeyChallenges).where(lte(passkeyChallenges.expiresAt, now.toISOString()));
  const waiting = await db.select({ n: count() }).from(passkeyChallenges).get();
  if ((waiting?.n ?? 0) >= PASSKEY_MAX_CHALLENGES)
    throw new PasskeyError("too_many_challenges", "too many passkey ceremonies at once; try again later");
  await db.insert(passkeyChallenges).values({
    challengeHash: await sha256Hex(challenge),
    purpose,
    userId,
    expiresAt: new Date(now.getTime() + PASSKEY_CHALLENGE_TTL_MS).toISOString(),
  });
}

/**
 * Deletes the challenge and says whether it was there for this purpose and
 * user, and still fresh. Deleting first makes it single-use whatever the
 * rest of the ceremony decides.
 */
async function takeChallenge(
  db: Database,
  challenge: string,
  purpose: Purpose,
  userId: number | null,
  now: Date,
): Promise<boolean> {
  const [row] = await db
    .delete(passkeyChallenges)
    .where(
      and(
        eq(passkeyChallenges.challengeHash, await sha256Hex(challenge)),
        eq(passkeyChallenges.purpose, purpose),
        userId === null ? isNull(passkeyChallenges.userId) : eq(passkeyChallenges.userId, userId),
      ),
    )
    .returning({ expiresAt: passkeyChallenges.expiresAt })
    .all();
  return row !== undefined && Date.parse(row.expiresAt) > now.getTime();
}

const transportsOf = (json: string): AuthenticatorTransportFuture[] => {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((t): t is AuthenticatorTransportFuture => typeof t === "string") : [];
  } catch {
    return [];
  }
};
type AuthenticatorTransportFuture = NonNullable<RegistrationResponseJSON["response"]["transports"]>[number];

/** The WebAuthn user handle: the user's id, which names nobody. */
const userHandle = (userId: number) => new TextEncoder().encode(String(userId));

/** The options for `navigator.credentials.create`, for `user` adding a passkey. */
export async function registrationOptions(
  db: Database,
  rp: RelyingParty,
  user: User,
  now: Date = new Date(),
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const existing = await db
    .select({ id: passkeys.id, transports: passkeys.transports })
    .from(passkeys)
    .where(eq(passkeys.userId, user.id))
    .all();
  if (existing.length >= PASSKEYS_PER_USER)
    throw new PasskeyError("too_many_passkeys", `an account keeps at most ${PASSKEYS_PER_USER} passkeys`);
  const options = await generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userName: user.username,
    userID: userHandle(user.id),
    attestationType: "none",
    timeout: PASSKEY_CHALLENGE_TTL_MS,
    // Discoverable, so the login page needs no username.
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: existing.map(({ id, transports }) => ({ id, transports: transportsOf(transports) })),
  });
  await keepChallenge(db, options.challenge, "register", user.id, now);
  return options;
}

/** Verifies the browser's answer to `registrationOptions` and stores the passkey under `name`. */
export async function registerPasskey(
  db: Database,
  rp: RelyingParty,
  user: User,
  input: { name: unknown; response: RegistrationResponseJSON },
  now: Date = new Date(),
): Promise<ListedPasskey> {
  const name = passkeyName(input.name);
  let verified: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verified = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: (challenge) => takeChallenge(db, challenge, "register", user.id, now),
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
    });
  } catch {
    // The library's message can quote the challenge: it stays out of the answer.
    verified = { verified: false };
  }
  if (!verified.verified) throw new PasskeyError("invalid_passkey", "the passkey could not be verified");
  const { credential } = verified.registrationInfo;
  const stamp = now.toISOString();
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(passkeys).where(eq(passkeys.userId, user.id)).all();
  if (n >= PASSKEYS_PER_USER)
    throw new PasskeyError("too_many_passkeys", `an account keeps at most ${PASSKEYS_PER_USER} passkeys`);
  const inserted = await db
    .insert(passkeys)
    .values({
      id: credential.id,
      userId: user.id,
      publicKey: isoBase64URL.fromBuffer(credential.publicKey),
      counter: credential.counter,
      transports: JSON.stringify(credential.transports ?? []),
      name,
      createdAt: stamp,
    })
    .onConflictDoNothing()
    .returning({ id: passkeys.id })
    .all();
  if (inserted.length === 0) throw new PasskeyError("passkey_exists", "this passkey is already registered");
  return { id: credential.id, name, createdAt: stamp, lastUsedAt: null };
}

/** The options for `navigator.credentials.get`: any discoverable passkey of this site. */
export async function authenticationOptions(
  db: Database,
  rp: RelyingParty,
  now: Date = new Date(),
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const options = await generateAuthenticationOptions({
    rpID: rp.id,
    userVerification: "required",
    timeout: PASSKEY_CHALLENGE_TTL_MS,
  });
  await keepChallenge(db, options.challenge, "login", null, now);
  return options;
}

export type PasskeyOwner = { user: User; disabled: boolean };

/** Who owns the credential `id`, or null when no account has it. */
export async function passkeyOwner(db: Database, id: string): Promise<PasskeyOwner | null> {
  const row = await db
    .select({ id: users.id, username: users.username, role: users.role, disabledAt: users.disabledAt })
    .from(passkeys)
    .innerJoin(users, eq(users.id, passkeys.userId))
    .where(eq(passkeys.id, id))
    .get();
  return row
    ? { user: { id: row.id, username: row.username, role: row.role }, disabled: row.disabledAt !== null }
    : null;
}

/**
 * Verifies a sign-in assertion: a fresh login challenge, this site's origin
 * and rp id, user verification, the stored public key, a signature counter
 * that went up (or stays 0 on authenticators that keep none), and a user
 * handle, when sent, that is the owner's. Returns true and records the use,
 * or false.
 */
export async function verifyPasskeyLogin(
  db: Database,
  rp: RelyingParty,
  owner: User,
  response: AuthenticationResponseJSON,
  now: Date = new Date(),
): Promise<boolean> {
  const row = await db.select().from(passkeys).where(eq(passkeys.id, response.id)).get();
  if (!row || row.userId !== owner.id) return false;
  const handle = response.response.userHandle;
  if (handle !== undefined && handle !== isoBase64URL.fromBuffer(userHandle(owner.id))) return false;
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response,
      expectedChallenge: (challenge) => takeChallenge(db, challenge, "login", null, now),
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
      credential: {
        id: row.id,
        publicKey: isoBase64URL.toBuffer(row.publicKey),
        counter: row.counter,
        transports: transportsOf(row.transports),
      },
    });
    if (!verified) return false;
    await db
      .update(passkeys)
      .set({ counter: authenticationInfo.newCounter, lastUsedAt: now.toISOString() })
      .where(eq(passkeys.id, row.id));
    return true;
  } catch {
    return false;
  }
}
