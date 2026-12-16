import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Database } from "../database.ts";
import { errorBody } from "../http-errors.ts";
import { createInvite, listUsers, updateUser } from "./admin.ts";
import { type ApiEnv, requireRole } from "./http.ts";
import { ROLES } from "./schema.ts";
import { UserError } from "./users.ts";

const STATUS: Record<UserError["code"], 404 | 409 | 422> = {
  invalid_username: 422,
  invalid_password: 422,
  invalid_role: 422,
  username_taken: 409,
  last_admin: 409,
  no_such_user: 404,
  invalid_invite: 404,
};

/** The answer for a refused account change: the error's code and message. */
export const userError = (c: Context, error: UserError) =>
  c.json(errorBody(error.code, error.message), STATUS[error.code]);

const InviteSchema = z.object({ role: z.enum(ROLES) });
const ChangeSchema = z
  .object({ role: z.enum(ROLES).optional(), disabled: z.boolean().optional() })
  .refine((change) => change.role !== undefined || change.disabled !== undefined);

/**
 * Admin only, under `/api/_tansu/users`: list the accounts, invite one by a
 * one-time link, change a role, disable or enable (M2-02).
 */
export function userAdminRoutes(api: Hono<ApiEnv>, { db, now }: { db: Database; now: () => Date }): void {
  api.get("/_tansu/users", requireRole("admin"), async (c) => c.json({ users: await listUsers(db) }));

  api.post("/_tansu/users/invites", requireRole("admin"), async (c) => {
    const body = InviteSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(errorBody("invalid_role", "the role is admin, editor or viewer"), 422);
    const admin = c.get("user");
    // requireRole has run: there is a user.
    const invite = await createInvite(db, { role: body.data.role, createdBy: admin?.id ?? 0 }, now);
    return c.json(invite, 201);
  });

  api.patch("/_tansu/users/:id", requireRole("admin"), async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id < 1) return c.json(errorBody("no_such_user", "no such user"), 404);
    const body = ChangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(errorBody("invalid_request", "send a role, disabled, or both"), 400);
    try {
      return c.json({ user: await updateUser(db, id, body.data, now) });
    } catch (error) {
      if (error instanceof UserError) return userError(c, error);
      throw error;
    }
  });
}
