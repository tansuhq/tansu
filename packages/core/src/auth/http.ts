import { type Context, Hono, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { Database } from "../database.ts";
import { apiErrors, errorBody, type Upload } from "../http-errors.ts";
import { sha256Hex } from "../migrations.ts";
import { adminExists, checkSetup, type InstanceSettings, readInstanceSettings, runSetup } from "../setup.ts";
import { acceptInvite, inviteRole } from "./admin.ts";
import { userAdminRoutes, userError } from "./admin-http.ts";
import { apiTokenRoutes } from "./api-tokens-http.ts";
import { type Cidr, insideAny, parseCidr } from "./cidr.ts";
import { type PasskeyAvailability, passkeyAvailability } from "./passkeys.ts";
import { passkeyRoutes } from "./passkeys-http.ts";
import type { PasswordHasher } from "./password.ts";
import { passwordRoutes } from "./password-http.ts";
import { FailureLimiter } from "./rate-limit.ts";
import type { Role } from "./schema.ts";
import { createSession, resolveSession, revokeSession, SESSION_ABSOLUTE_MS, sessionCookieName } from "./sessions.ts";
import { createLoginTicket, totpEnabled } from "./totp.ts";
import { totpRoutes } from "./totp-http.ts";
import { findUser, hasRole, type User, UserError } from "./users.ts";
import { visitorOf } from "./visitor.ts";

// The core's HTTP surface for accounts (docs/security-model.md,
// "Authentication and sessions" and "Requests"). Errors answer
// `{ error: { code, message } }` (docs/plugin-api.md, Routes).

export type ApiEnv = { Variables: { user: User | undefined } };

export const LOGIN_ACCOUNT_LIMIT = { limit: 5, windowMs: 15 * 60 * 1000 };
export const LOGIN_ADDRESS_LIMIT = { limit: 20, windowMs: 15 * 60 * 1000 };

const fail = (c: Context, status: 400 | 401 | 403 | 409 | 415 | 429, code: string, message: string) =>
  c.json(errorBody(code, message), status);

/**
 * Writes (every method but GET, HEAD and OPTIONS) must send
 * `Content-Type: application/json` and, when the browser sends
 * `Sec-Fetch-Site`, come from the same origin. Together with SameSite=Lax
 * cookies this rejects cross-site form posts and simple requests.
 */
export function writeGuard(uploads: readonly Upload[] = []): MiddlewareHandler {
  const fileTypes = new Map(uploads.map((upload) => [upload.path, upload.type]));
  return async (c, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return next();
    const site = c.req.header("Sec-Fetch-Site");
    if (site !== undefined && site !== "same-origin")
      return fail(c, 403, "cross_site", "writes must come from the same origin");
    const type = (c.req.header("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json" && (type === undefined || fileTypes.get(c.req.path) !== type))
      return fail(c, 415, "unsupported_media_type", "writes must send Content-Type: application/json");
    return next();
  };
}

/** 401 without a session, 403 when the user's role is below `needed`. */
export function requireRole(needed: Role): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (!user) return fail(c, 401, "unauthenticated", "log in first");
    if (!hasRole(user.role, needed)) return fail(c, 403, "forbidden", `this needs the ${needed} role`);
    return next();
  };
}

const LoginSchema = z.object({ username: z.string().min(1).max(256), password: z.string().min(1).max(4096) });
const AcceptSchema = z.object({
  token: z.string().min(1).max(256),
  username: z.string().max(256),
  password: z.string().max(4096),
});

/** Whether `given` is `expected`, compared by hash so the time taken says nothing about how much of it matched. */
async function sameText(given: unknown, expected: string): Promise<boolean> {
  return typeof given === "string" && (await sha256Hex(given)) === (await sha256Hex(expected));
}

export type AuthOptions = {
  db: Database;
  hasher: PasswordHasher;
  /** True when TANSU_PUBLIC_URL is https: the cookie gets `Secure` and the `__Host-` prefix. */
  secure: boolean;
  /** TANSU_PUBLIC_URL, the passkeys' relying party; without it passkeys are off. */
  publicUrl?: string | null | undefined;
  /** TANSU_TRUSTED_HEADER and TANSU_TRUSTED_PROXIES; null or absent when the mode is off. */
  trustedHeader?: { header: string; proxies: readonly string[] } | null | undefined;
  /** TANSU_TRUSTED_PROXIES: whose X-Forwarded-For is believed, for the limit on failed logins only. */
  trustedProxies?: readonly string[] | undefined;
  /** The connection's own address as the platform sees it. */
  clientAddress: (c: Context) => string | undefined;
  /** TANSU_SETUP_CODE: while it is set, setup answers only to who sends it. */
  setupCode?: string | null | undefined;
  /** Where a handler's unexpected error is reported, as one JSON line (see `apiErrors`). */
  log?: (line: string) => void;
  /** Called once setup has stored the instance settings, so the running instance can use them. */
  onSetup?: (instance: InstanceSettings) => void | Promise<void>;
  /** Routes that take a file as their raw body (full paths, `/api/...`). */
  uploads?: readonly Upload[];
  now?: () => Date;
};

/**
 * The `/api` app: the write guard and the session lookup on every request,
 * then the core's account routes under `/api/_tansu/`: `setup` (status and
 * first-boot setup), `login`, `logout` and `me`. Later routes (plugins,
 * settings) mount on the app this returns.
 */
export function createApi({
  db,
  hasher,
  secure,
  publicUrl,
  trustedHeader,
  trustedProxies = [],
  clientAddress,
  setupCode,
  onSetup,
  log,
  uploads = [],
  now = () => new Date(),
}: AuthOptions): Hono<ApiEnv> {
  const cookie = sessionCookieName(secure);
  const clock = () => now().getTime();
  // Accounts are keyed by user id: one entry per real user, so the map
  // stays small and no flood of made-up names can evict a locked account.
  // Unknown names get a limiter of their own with the same limit, so a
  // lockout answers alike whether the account exists or not.
  const byAccount = new FailureLimiter({ ...LOGIN_ACCOUNT_LIMIT, now: clock, maxKeys: Number.POSITIVE_INFINITY });
  const byUnknownName = new FailureLimiter({ ...LOGIN_ACCOUNT_LIMIT, now: clock });
  const byAddress = new FailureLimiter({ ...LOGIN_ADDRESS_LIMIT, now: clock });
  const visitor = visitorOf({ peer: clientAddress, proxies: trustedProxies, log });
  // Verified against when the username is unknown, so both failures cost
  // the same time and answer the same error.
  let decoy: Promise<string> | undefined;

  const api = new Hono<ApiEnv>().basePath("/api");
  apiErrors(api, log, uploads);
  api.use(writeGuard(uploads));
  const trusted = trustedHeader
    ? {
        header: trustedHeader.header.toLowerCase(),
        cidrs: trustedHeader.proxies.map((text) => parseCidr(text)).filter((cidr): cidr is Cidr => cidr !== null),
      }
    : null;
  api.use(async (c, next) => {
    // The trusted-header mode (ADR 0011): from a proxy inside the CIDRs the
    // header names the user; from anywhere else it is dropped before any
    // route, a plugin's included, can read it. The peer is the socket's
    // address, never X-Forwarded-For.
    const named = trusted ? c.req.raw.headers.get(trusted.header) : null;
    if (trusted && named !== null) {
      if (insideAny(trusted.cidrs, clientAddress(c))) {
        const user = await findUser(db, named);
        if (!user || user.disabled)
          return fail(c, 401, "unknown_user", "the authenticating proxy named no enabled user");
        c.set("user", { id: user.id, username: user.username, role: user.role });
        return next();
      }
      c.req.raw.headers.delete(trusted.header);
    }
    const token = getCookie(c, cookie);
    c.set("user", token ? ((await resolveSession(db, token, now())) ?? undefined) : undefined);
    return next();
  });

  const startSession = async (c: Context, user: User) => {
    const session = await createSession(db, user.id, now());
    setCookie(c, cookie, session.token, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure,
      maxAge: Math.floor(SESSION_ABSOLUTE_MS / 1000),
    });
    return c.json({ user: { id: user.id, username: user.username, role: user.role } });
  };

  // Public: the shell asks before anyone can log in. `language` is the
  // instance's default UI language, for the login page.
  api.get("/_tansu/setup", async (c) => {
    if (!(await adminExists(db))) return c.json({ needed: true, ...(setupCode ? { code: true } : {}) });
    const instance = await readInstanceSettings(db);
    return c.json({ needed: false, ...(instance ? { language: instance.language } : {}) });
  });

  api.post("/_tansu/setup", async (c) => {
    if (await adminExists(db)) return fail(c, 409, "setup_done", "this instance is already set up");
    const body: unknown = await c.req.json().catch(() => null);
    if (setupCode) {
      // Before any other check, and with the logins' limit per address, so a
      // stranger learns nothing and cannot try codes for long.
      const address = visitor(c) ?? "unknown";
      const wait = byAddress.retryAfter(address);
      if (wait > 0) {
        c.header("Retry-After", String(Math.ceil(wait / 1000)));
        return fail(c, 429, "too_many_attempts", "too many wrong codes; try again later");
      }
      if (!(await sameText((body as { code?: unknown } | null)?.code, setupCode))) {
        byAddress.fail(address);
        return c.json(
          { error: { code: "validation", message: "the setup code is not right", fields: { code: "code" } } },
          422,
        );
      }
    }
    const checked = checkSetup(body);
    if (!checked.ok)
      return c.json(
        { error: { code: "validation", message: "some fields are not valid", fields: checked.fields } },
        422,
      );
    const user = await runSetup(db, hasher, checked, now);
    if (!user) return fail(c, 409, "setup_done", "this instance is already set up");
    await onSetup?.(checked.instance);
    // The admin is signed in: setup is the first login.
    return startSession(c, user);
  });

  api.post("/_tansu/login", async (c) => {
    const body = LoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return fail(c, 400, "invalid_request", "send a username and a password");
    const address = visitor(c) ?? "unknown";
    const user = await findUser(db, body.data.username);
    // The same folding as the column's COLLATE NOCASE: ASCII only.
    const [accounts, account] = user
      ? [byAccount, String(user.id)]
      : [byUnknownName, body.data.username.trim().replace(/[A-Z]/g, (ch) => ch.toLowerCase())];
    const wait = Math.max(accounts.retryAfter(account), byAddress.retryAfter(address));
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return fail(c, 429, "too_many_attempts", "too many failed logins; try again later");
    }

    // Counted before the slow verify, so parallel attempts cannot all slip
    // under the limit; a success takes its count back.
    accounts.fail(account);
    byAddress.fail(address);
    decoy ??= hasher.hash("decoy password, never a real one");
    const ok = user
      ? await hasher.verify(body.data.password, user.passwordHash)
      : await hasher.verify(body.data.password, await decoy).then(() => false);
    if (!user || !ok) return fail(c, 401, "invalid_credentials", "wrong username or password");
    // Said only to someone who knows the password; the count stays.
    if (user.disabled) return fail(c, 403, "account_disabled", "an admin has disabled this account");
    // With TOTP on, the password step makes no session: it hands out a
    // ticket for the code step, and the counts stay until that succeeds.
    if (await totpEnabled(db, user.id))
      return c.json({ secondFactor: "totp", ticket: await createLoginTicket(db, user.id, now()) });

    accounts.reset(account);
    byAddress.forgive(address);
    return startSession(c, user);
  });

  // Public: the invite page shows the role before the invitee picks a name.
  api.get("/_tansu/invites/:token", async (c) => {
    const role = await inviteRole(db, c.req.param("token"), now());
    return role ? c.json({ role }) : c.json(errorBody("invalid_invite", "this invite is not valid any more"), 404);
  });

  // Public: the invitee becomes a user and is signed in.
  api.post("/_tansu/invites/accept", async (c) => {
    const body = AcceptSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return fail(c, 400, "invalid_request", "send a token, a username and a password");
    try {
      return startSession(c, await acceptInvite(db, hasher, body.data, now));
    } catch (error) {
      if (error instanceof UserError) return userError(c, error);
      throw error;
    }
  });

  userAdminRoutes(api, { db, now });
  const availability: PasskeyAvailability = passkeyAvailability(publicUrl);
  passkeyRoutes(api, { db, availability, now, limits: { byAccount, byAddress }, clientAddress: visitor, startSession });
  totpRoutes(api, { db, now, limits: { byAccount, byAddress }, clientAddress: visitor, startSession });
  passwordRoutes(api, { db, hasher, now, byAccount, startSession });
  apiTokenRoutes(api, { db, now });

  api.post("/_tansu/logout", async (c) => {
    const token = getCookie(c, cookie);
    if (token) await revokeSession(db, token);
    deleteCookie(c, cookie, { path: "/", secure, httpOnly: true, sameSite: "Lax" });
    return c.body(null, 204);
  });

  api.get("/_tansu/me", requireRole("viewer"), (c) => c.json({ user: c.get("user") }));

  // Settings → Instance: how users can sign in, as this process runs.
  api.get("/_tansu/instance/auth", requireRole("admin"), (c) =>
    c.json({
      trustedHeader: trusted ? { header: trusted.header, proxies: trusted.cidrs.map((cidr) => cidr.text) } : null,
      passkeys: availability.enabled ? { enabled: true } : { enabled: false, reason: availability.reason },
    }),
  );

  return api;
}
