import type { Clock, HttpFetch } from "@tansuhq/sdk";
import { SheetError } from "./client.ts";

// Signing in with a service account's key: an assertion signed with the
// account's private key (RFC 7523) buys a token that lasts an hour. The key
// is a secret of the plugin's settings, and leaves this file only as a
// signature.

export type Account = { email: string; privateKey: string };

/** What a token may do. Asking for less is the only limit on a key that could do more. */
export type Access = "read" | "write";
const SCOPES: Record<Access, string> = {
  read: "https://www.googleapis.com/auth/spreadsheets.readonly",
  write: "https://www.googleapis.com/auth/spreadsheets",
};

/** Fixed, whatever the key file's `token_uri` says: the assertion goes to Google or nowhere. */
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const LIFETIME_S = 3600;
/** A token this close to its end is replaced, so that it does not expire halfway through a sync. */
const MARGIN_MS = 5 * 60_000;

/** The account in the JSON key file Google hands out, or null when the text is not one. */
export function readAccount(text: unknown): Account | null {
  if (typeof text !== "string") return null;
  try {
    const { type, client_email: email, private_key: privateKey } = JSON.parse(text) as Record<string, unknown>;
    if (type !== "service_account" || typeof email !== "string" || typeof privateKey !== "string") return null;
    return /^[^\s@]+@[^\s@]+$/.test(email) ? { email, privateKey } : null;
  } catch {
    return null;
  }
}

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const encoded = (value: object) => base64url(new TextEncoder().encode(JSON.stringify(value)));

async function sign(text: string, pem: string): Promise<string> {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const der = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, algorithm, false, ["sign"]);
  return base64url(new Uint8Array(await crypto.subtle.sign(algorithm, key, new TextEncoder().encode(text))));
}

async function assertion({ email, privateKey }: Account, access: Access, now: Date): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  const claims = { iss: email, scope: SCOPES[access], aud: TOKEN_URL, iat, exp: iat + LIFETIME_S };
  const text = `${encoded({ alg: "RS256", typ: "JWT" })}.${encoded(claims)}`;
  // A key that cannot be read, or cannot sign, says nothing of itself in the error.
  const signature = await sign(text, privateKey).catch(() => {
    throw new SheetError("credentials");
  });
  return `${text}.${signature}`;
}

export type TokenOptions = {
  fetch: HttpFetch;
  clock: Pick<Clock, "now">;
  /** The account as the settings hold it now. */
  account(): Account | null;
};

/**
 * Tokens for the account in the settings. One is kept per access until it is
 * about to expire, or the key changes; requests that come together share the
 * exchange.
 */
export function tokenSource({ fetch, clock, account }: TokenOptions): (access: Access) => Promise<string> {
  type Kept = { key: string; until: number; token: Promise<string> };
  const kept = new Map<Access, Kept>();

  async function exchange(from: Account, access: Access): Promise<{ token: string; seconds: number }> {
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: await assertion(from, access, clock.now()),
    });
    const response = await fetch(TOKEN_URL, { method: "POST", body, redirect: "error" }).catch(() => {
      throw new SheetError("unavailable");
    });
    if (!response.ok) throw new SheetError(response.status >= 500 ? "unavailable" : "credentials");
    const answer = (await response.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (typeof answer?.access_token !== "string" || typeof answer.expires_in !== "number")
      throw new SheetError("bad_answer");
    return { token: answer.access_token, seconds: answer.expires_in };
  }

  return async (access) => {
    const from = account();
    if (!from) throw new SheetError("credentials");
    const key = `${from.email}\n${from.privateKey}`;
    const now = clock.now().getTime();
    const last = kept.get(access);
    if (last && last.key === key && now < last.until) return last.token;
    const fresh: Kept = {
      key,
      until: now + LIFETIME_S * 1000 - MARGIN_MS,
      token: exchange(from, access).then(
        ({ token, seconds }) => {
          fresh.until = now + seconds * 1000 - MARGIN_MS;
          return token;
        },
        (error: unknown) => {
          // The next request tries again.
          if (kept.get(access) === fresh) kept.delete(access);
          throw error;
        },
      ),
    };
    kept.set(access, fresh);
    return fresh.token;
  };
}
