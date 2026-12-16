import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Database } from "../database.ts";
import { errorBody } from "../http-errors.ts";
import { type ApiEnv, requireRole } from "./http.ts";
import type { FailureLimiter } from "./rate-limit.ts";
import {
  confirmTotp,
  disableTotp,
  dropLoginTicket,
  startTotp,
  TotpError,
  ticketUser,
  totpStatus,
  verifySecondFactor,
} from "./totp.ts";
import { findUserById, type User } from "./users.ts";

const STATUS: Record<TotpError["code"], 401 | 409> = {
  totp_enabled: 409,
  totp_not_started: 409,
  totp_not_enabled: 409,
  invalid_code: 401,
};

const CodeSchema = z.object({ code: z.string().min(1).max(64) });
const StepSchema = z.object({ ticket: z.string().min(1).max(256), code: z.string().min(1).max(64) });

export type TotpRouteOptions = {
  db: Database;
  now: () => Date;
  /** The password login's limiters: a wrong code counts against the same budget. */
  limits: { byAccount: FailureLimiter; byAddress: FailureLimiter };
  clientAddress: (c: Context) => string | undefined;
  startSession: (c: Context, user: User) => Promise<Response>;
};

/**
 * TOTP (M2-04): the signed-in user's status, enrolment, confirmation and
 * turning it off under `/api/_tansu/totp`, and the login's code step at
 * `/api/_tansu/login/totp`, which creates the session the password step held back.
 */
export function totpRoutes(
  api: Hono<ApiEnv>,
  { db, now, limits, clientAddress, startSession }: TotpRouteOptions,
): void {
  const me = (c: Context<ApiEnv>): User => c.get("user") as User;
  const tooMany = (c: Context, wait: number) => {
    c.header("Retry-After", String(Math.ceil(wait / 1000)));
    return c.json(errorBody("too_many_attempts", "too many failed attempts; try again later"), 429);
  };
  const refused = (c: Context, error: unknown) => {
    if (!(error instanceof TotpError)) throw error;
    return c.json(errorBody(error.code, error.message), STATUS[error.code]);
  };

  api.get("/_tansu/totp", requireRole("viewer"), async (c) => c.json(await totpStatus(db, me(c).id)));

  api.post("/_tansu/totp/start", requireRole("viewer"), async (c) => {
    try {
      return c.json(await startTotp(db, me(c)));
    } catch (error) {
      return refused(c, error);
    }
  });

  // Confirming and turning off take a code: a wrong one counts as a failed login.
  for (const [path, run] of [
    [
      "/_tansu/totp/confirm",
      async (c: Context<ApiEnv>, code: string) =>
        c.json({ recoveryCodes: await confirmTotp(db, me(c).id, code, now()) }),
    ],
    [
      "/_tansu/totp/disable",
      async (c: Context<ApiEnv>, code: string) => {
        await disableTotp(db, me(c).id, code, now());
        return c.body(null, 204);
      },
    ],
  ] as const)
    api.post(path, requireRole("viewer"), async (c) => {
      const body = CodeSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json(errorBody("invalid_request", "send a code"), 400);
      const account = String(me(c).id);
      const wait = limits.byAccount.retryAfter(account);
      if (wait > 0) return tooMany(c, wait);
      try {
        const response = await run(c, body.data.code);
        limits.byAccount.reset(account);
        return response;
      } catch (error) {
        if (error instanceof TotpError && error.code === "invalid_code") limits.byAccount.fail(account);
        return refused(c, error);
      }
    });

  api.post("/_tansu/login/totp", async (c) => {
    const address = clientAddress(c) ?? "unknown";
    const addressWait = limits.byAddress.retryAfter(address);
    if (addressWait > 0) return tooMany(c, addressWait);
    const body = StepSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(errorBody("invalid_request", "send the ticket and a code"), 400);
    const userId = await ticketUser(db, body.data.ticket, now());
    const user = userId === null ? null : await findUserById(db, userId);
    if (!user) return c.json(errorBody("invalid_ticket", "sign in with your password again"), 401);
    const account = String(user.id);
    const wait = limits.byAccount.retryAfter(account);
    if (wait > 0) return tooMany(c, wait);
    limits.byAccount.fail(account);
    limits.byAddress.fail(address);
    if (!(await verifySecondFactor(db, user.id, body.data.code, now())))
      return c.json(errorBody("invalid_code", "the code is not valid"), 401);
    await dropLoginTicket(db, body.data.ticket);
    if (user.disabled) return c.json(errorBody("account_disabled", "an admin has disabled this account"), 403);
    limits.byAccount.reset(account);
    limits.byAddress.forgive(address);
    return startSession(c, { id: user.id, username: user.username, role: user.role });
  });
}
