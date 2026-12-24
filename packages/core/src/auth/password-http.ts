import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Database } from "../database.ts";
import { errorBody } from "../http-errors.ts";
import { type ApiEnv, requireRole } from "./http.ts";
import type { PasswordHasher } from "./password.ts";
import type { FailureLimiter } from "./rate-limit.ts";
import { changePassword, findUser, PasswordSchema, type User } from "./users.ts";

const ChangeSchema = z.object({ current: z.string().max(4096), password: z.string().max(4096) });

/**
 * POST /api/_tansu/password `{ current, password }`: the signed-in user
 * changes their own password. It takes the current one, so that a session
 * left open is not enough, and a wrong one counts as a failed login. Every
 * session and API token of the account ends; the caller gets a new session.
 */
export function passwordRoutes(
  api: Hono<ApiEnv>,
  options: {
    db: Database;
    hasher: PasswordHasher;
    now: () => Date;
    /** The password login's limiter: a wrong password counts against the same budget. */
    byAccount: FailureLimiter;
    startSession: (c: Context, user: User) => Promise<Response>;
  },
): void {
  const { db, hasher, now, byAccount, startSession } = options;
  const refuse = (c: Context, fields: Record<string, string>) =>
    c.json({ error: { code: "validation", message: "some fields are not valid", fields } }, 422);

  api.post("/_tansu/password", requireRole("viewer"), async (c) => {
    const me = c.get("user") as User;
    const body = ChangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(errorBody("invalid_request", "send the current and the new password"), 400);
    // Before the current one is tried, so a new password that is too short costs no attempt.
    if (!PasswordSchema.safeParse(body.data.password).success) return refuse(c, { password: "password" });
    const account = String(me.id);
    const wait = byAccount.retryAfter(account);
    if (wait > 0) {
      c.header("Retry-After", String(Math.ceil(wait / 1000)));
      return c.json(errorBody("too_many_attempts", "too many failed attempts; try again later"), 429);
    }
    // Counted before the slow verify, as at login.
    byAccount.fail(account);
    const stored = await findUser(db, me.username);
    if (!stored || !(await hasher.verify(body.data.current, stored.passwordHash)))
      return refuse(c, { current: "current" });
    byAccount.reset(account);
    await changePassword(db, hasher, me.id, body.data.password, now);
    return startSession(c, me);
  });
}
