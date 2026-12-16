import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Role, RouteEnv, RouteUser } from "../src/host-api.ts";
import * as sdk from "../src/index.ts";
import { hasRole, ROLES, requireRole } from "../src/roles.ts";

function app(user: RouteUser | null) {
  const a = new Hono<RouteEnv>();
  a.use(async (c, next) => {
    if (user) c.set("user", user);
    await next();
  });
  a.get("/editor", requireRole("editor"), (c) => c.text("ok"));
  a.get("/admin", requireRole("admin"), (c) => c.text("ok"));
  return a;
}

describe("hasRole", () => {
  it("orders viewer below editor below admin", () => {
    expect(ROLES).toEqual(["viewer", "editor", "admin"]);
    const table = ROLES.map((role) => ROLES.map((needed) => hasRole(role, needed)));
    expect(table).toEqual([
      [true, false, false],
      [true, true, false],
      [true, true, true],
    ]);
  });
});

describe("requireRole", () => {
  it.each([
    ["viewer", 403, 403],
    ["editor", 200, 403],
    ["admin", 200, 200],
  ] as const)(
    "lets a %s through to the editor route with %i and the admin route with %i",
    async (role, editor, admin) => {
      const a = app({ id: 7, role });
      expect((await a.request("/editor")).status).toBe(editor);
      expect((await a.request("/admin")).status).toBe(admin);
    },
  );

  it("answers with the core's error shape", async () => {
    const response = await app({ id: 7, role: "viewer" }).request("/admin");
    expect(await response.json()).toEqual({ error: { code: "forbidden", message: "this needs the admin role" } });
    const anonymous = await app(null).request("/editor");
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({ error: { code: "unauthenticated", message: "log in first" } });
  });

  it("refuses a role it does not know when the route is built", () => {
    expect(() => requireRole("owner" as Role)).toThrow(/unknown role "owner"/);
  });

  it("is exported from the package", () => {
    for (const name of ["requireRole", "hasRole", "ROLES"]) expect(sdk).toHaveProperty(name);
  });
});
