import type { MiddlewareHandler } from "hono";
import type { Role, RouteEnv } from "./host-api.ts";

// The role check for plugin routes (docs/plugin-api.md, Routes). The SDK
// cannot import the core (ADR 0014), so the order is written out here; the
// server's tests hold it equal to the core's.

/** Roles from least to most: each grants everything the ones before it grant. */
export const ROLES: readonly Role[] = Object.freeze(["viewer", "editor", "admin"]);

/** True when `role` grants at least what `needed` grants. */
export function hasRole(role: Role, needed: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(needed);
}

/**
 * Route middleware: 403 when the signed-in user's role is below `needed`.
 * It raises the default rule (GET and HEAD need viewer, other methods editor);
 * it cannot lower it, because the default runs first.
 */
export function requireRole(needed: Role): MiddlewareHandler<RouteEnv> {
  if (!ROLES.includes(needed)) throw new TypeError(`requireRole: unknown role ${JSON.stringify(needed)}`);
  return async (c, next) => {
    const user = c.get("user");
    if (!user) return c.json({ error: { code: "unauthenticated", message: "log in first" } }, 401);
    if (!hasRole(user.role, needed))
      return c.json({ error: { code: "forbidden", message: `this needs the ${needed} role` } }, 403);
    return next();
  };
}
