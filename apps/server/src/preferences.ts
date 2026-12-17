import { type ApiEnv, type Database, readPreference, requireRole, writePreference } from "@tansuhq/core";
import { HomeLayoutSchema, NavPrefsSchema, ThemePrefSchema } from "@tansuhq/ui/spec";
import type { Hono } from "hono";

// A user's own preferences (M2-17): GET and PUT
// /api/_tansu/me/preferences/:key. Every signed-in user, viewers too, reads
// and writes only their own. Each key has a schema here; a stored value that
// no longer passes reads as null, so the shell falls back to its default
// (the M2-26 rule for settings), and is replaced on the next save.

type Schema = {
  safeParse: (
    value: unknown,
  ) =>
    | { success: true; data: unknown }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
};

export const PREFERENCES: Readonly<Record<string, Schema>> = Object.freeze({
  home: HomeLayoutSchema,
  nav: NavPrefsSchema,
  theme: ThemePrefSchema,
});

// requireRole has run on every route here: there is a user.
const signedIn = (user: ApiEnv["Variables"]["user"]) => user as NonNullable<typeof user>;

const fail = (code: string, message: string) => ({ error: { code, message } });

export function preferenceRoutes(
  api: Hono<ApiEnv>,
  { db, now = () => new Date() }: { db: Database; now?: () => Date },
): void {
  const schemaOf = (key: string) => (Object.hasOwn(PREFERENCES, key) ? PREFERENCES[key] : undefined);

  api.get("/_tansu/me/preferences/:key", requireRole("viewer"), async (c) => {
    const key = c.req.param("key");
    const schema = schemaOf(key);
    if (!schema) return c.json(fail("not_found", `no preference ${key}`), 404);
    const user = signedIn(c.get("user"));
    const parsed = schema.safeParse(await readPreference(db, user.id, key));
    return c.json({ value: parsed.success ? parsed.data : null });
  });

  api.put("/_tansu/me/preferences/:key", requireRole("viewer"), async (c) => {
    const key = c.req.param("key");
    const schema = schemaOf(key);
    if (!schema) return c.json(fail("not_found", `no preference ${key}`), 404);
    const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
    const parsed = schema.safeParse(body?.value);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
      return c.json(fail("invalid_input", `${where}${issue?.message ?? "not valid"}`), 400);
    }
    const user = signedIn(c.get("user"));
    await writePreference(db, user.id, key, parsed.data, now());
    return c.json({ value: parsed.data });
  });
}
