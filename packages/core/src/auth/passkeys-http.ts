import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Database } from "../database.ts";
import { errorBody } from "../http-errors.ts";
import { type ApiEnv, requireRole } from "./http.ts";
import {
  authenticationOptions,
  listPasskeys,
  type PasskeyAvailability,
  PasskeyError,
  passkeyOwner,
  registerPasskey,
  registrationOptions,
  removePasskey,
  renamePasskey,
  verifyPasskeyLogin,
} from "./passkeys.ts";
import { FailureLimiter } from "./rate-limit.ts";
import type { User } from "./users.ts";

/** Sign-in challenges one address may ask for in a window, so no one client fills the table. */
export const PASSKEY_OPTIONS_LIMIT = { limit: 60, windowMs: 15 * 60 * 1000 };

const STATUS: Record<PasskeyError["code"], 404 | 409 | 422 | 429> = {
  invalid_passkey: 422,
  invalid_name: 422,
  too_many_passkeys: 409,
  passkey_exists: 409,
  no_such_passkey: 404,
  too_many_challenges: 429,
};

const passkeyError = (c: Context, error: unknown) => {
  if (!(error instanceof PasskeyError)) throw error;
  return c.json(errorBody(error.code, error.message), STATUS[error.code]);
};

// The browser's credential, as @simplewebauthn/browser serialises it; the
// library checks the rest.
const Credential = z.looseObject({
  id: z.string().min(1).max(1400),
  rawId: z.string().max(1400),
  type: z.literal("public-key"),
  response: z.looseObject({}),
  clientExtensionResults: z.looseObject({}),
});
const RegisterSchema = z.object({ name: z.unknown(), response: Credential });
const LoginSchema = z.object({ response: Credential });
const RenameSchema = z.object({ name: z.unknown() });

export type PasskeyRouteOptions = {
  db: Database;
  availability: PasskeyAvailability;
  now: () => Date;
  /** The password login's limiters: a failed passkey counts against the same budget. */
  limits: { byAccount: FailureLimiter; byAddress: FailureLimiter };
  clientAddress: (c: Context) => string | undefined;
  startSession: (c: Context, user: User) => Promise<Response>;
};

/**
 * Under `/api/_tansu/passkeys` (M2-03): whether passkeys are on (public),
 * the signed-in user's list, registration, rename and removal, and the
 * sign-in ceremony (public), which creates the same session a password does.
 */
export function passkeyRoutes(
  api: Hono<ApiEnv>,
  { db, availability, now, limits, clientAddress, startSession }: PasskeyRouteOptions,
): void {
  const rp = availability.enabled ? availability.rp : null;
  const challengesByAddress = new FailureLimiter({ ...PASSKEY_OPTIONS_LIMIT, now: () => now().getTime() });
  const off = (c: Context) =>
    c.json(errorBody("passkeys_disabled", "passkeys need TANSU_PUBLIC_URL set to an https address"), 404);
  // requireRole("viewer") has run on these: there is a user.
  const me = (c: Context<ApiEnv>): User => c.get("user") as User;
  const tooMany = (c: Context, wait: number) => {
    c.header("Retry-After", String(Math.ceil(wait / 1000)));
    return c.json(errorBody("too_many_attempts", "too many failed logins; try again later"), 429);
  };

  api.get("/_tansu/passkeys/availability", (c) =>
    c.json(availability.enabled ? { enabled: true } : { enabled: false, reason: availability.reason }),
  );

  api.get("/_tansu/passkeys", requireRole("viewer"), async (c) =>
    c.json({ passkeys: await listPasskeys(db, me(c).id) }),
  );

  api.post("/_tansu/passkeys/register/options", requireRole("viewer"), async (c) => {
    if (!rp) return off(c);
    try {
      return c.json(await registrationOptions(db, rp, me(c), now()));
    } catch (error) {
      return passkeyError(c, error);
    }
  });

  api.post("/_tansu/passkeys/register", requireRole("viewer"), async (c) => {
    if (!rp) return off(c);
    const body = RegisterSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(errorBody("invalid_request", "send a name and the browser's credential"), 400);
    try {
      const input = { name: body.data.name, response: body.data.response as unknown as RegistrationResponseJSON };
      return c.json(await registerPasskey(db, rp, me(c), input, now()), 201);
    } catch (error) {
      return passkeyError(c, error);
    }
  });

  api.patch("/_tansu/passkeys/:id", requireRole("viewer"), async (c) => {
    const body = RenameSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(errorBody("invalid_request", "send a name"), 400);
    try {
      await renamePasskey(db, me(c).id, c.req.param("id"), body.data.name);
      return c.body(null, 204);
    } catch (error) {
      return passkeyError(c, error);
    }
  });

  api.delete("/_tansu/passkeys/:id", requireRole("viewer"), async (c) => {
    try {
      await removePasskey(db, me(c).id, c.req.param("id"));
      return c.body(null, 204);
    } catch (error) {
      return passkeyError(c, error);
    }
  });

  api.post("/_tansu/passkeys/login/options", async (c) => {
    if (!rp) return off(c);
    // A client locked out of logins gets no new challenges either.
    const address = clientAddress(c) ?? "unknown";
    const wait = Math.max(limits.byAddress.retryAfter(address), challengesByAddress.retryAfter(address));
    if (wait > 0) return tooMany(c, wait);
    challengesByAddress.fail(address);
    try {
      return c.json(await authenticationOptions(db, rp, now()));
    } catch (error) {
      return passkeyError(c, error);
    }
  });

  api.post("/_tansu/passkeys/login", async (c) => {
    if (!rp) return off(c);
    const address = clientAddress(c) ?? "unknown";
    const addressWait = limits.byAddress.retryAfter(address);
    if (addressWait > 0) return tooMany(c, addressWait);
    const body = LoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(errorBody("invalid_request", "send the browser's credential"), 400);
    const response = body.data.response as unknown as AuthenticationResponseJSON;
    const owner = await passkeyOwner(db, response.id);
    const invalid = () => c.json(errorBody("invalid_credentials", "this passkey cannot sign in here"), 401);
    if (!owner) {
      limits.byAddress.fail(address);
      return invalid();
    }
    const account = String(owner.user.id);
    const accountWait = limits.byAccount.retryAfter(account);
    if (accountWait > 0) return tooMany(c, accountWait);
    // Counted before verifying, as the password login does; a success takes it back.
    limits.byAccount.fail(account);
    limits.byAddress.fail(address);
    if (!(await verifyPasskeyLogin(db, rp, owner.user, response, now()))) return invalid();
    if (owner.disabled) return c.json(errorBody("account_disabled", "an admin has disabled this account"), 403);
    limits.byAccount.reset(account);
    limits.byAddress.forgive(address);
    challengesByAddress.reset(address);
    return startSession(c, owner.user);
  });
}
