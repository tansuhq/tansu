import type { Context, Hono } from "hono";
import { z } from "zod";
import type { Database } from "../database.ts";
import { errorBody } from "../http-errors.ts";
import { ApiTokenError, createApiToken, listApiTokens, revokeApiToken } from "./api-tokens.ts";
import { type ApiEnv, requireRole } from "./http.ts";
import type { User } from "./users.ts";

const STATUS: Record<ApiTokenError["code"], 404 | 409 | 422> = {
  invalid_name: 422,
  invalid_days: 422,
  too_many_tokens: 409,
  no_such_token: 404,
};

const CreateSchema = z.object({ name: z.unknown(), days: z.unknown() });

/** Under `/api/_tansu/tokens`: the signed-in user's API tokens, whatever the role. */
export function apiTokenRoutes(api: Hono<ApiEnv>, { db, now }: { db: Database; now: () => Date }): void {
  const me = (c: Context<ApiEnv>): User => c.get("user") as User;
  const refused = (c: Context, error: unknown) => {
    if (!(error instanceof ApiTokenError)) throw error;
    return c.json(errorBody(error.code, error.message), STATUS[error.code]);
  };

  api.get("/_tansu/tokens", requireRole("viewer"), async (c) => c.json({ tokens: await listApiTokens(db, me(c).id) }));

  api.post("/_tansu/tokens", requireRole("viewer"), async (c) => {
    const body = CreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(errorBody("invalid_request", "send a name and a number of days"), 400);
    try {
      const { name, days } = body.data;
      c.header("Cache-Control", "no-store");
      return c.json(await createApiToken(db, me(c).id, { name, days }, now()), 201);
    } catch (error) {
      return refused(c, error);
    }
  });

  api.delete("/_tansu/tokens/:id", requireRole("viewer"), async (c) => {
    try {
      await revokeApiToken(db, me(c).id, Number(c.req.param("id")));
      return c.body(null, 204);
    } catch (error) {
      return refused(c, error);
    }
  });
}
