import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUser, LOGIN_ACCOUNT_LIMIT, type Role } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

const PASSWORD = "correct horse battery";
const json = { "Content-Type": "application/json" };

async function start() {
  const base = mkdtempSync(join(tmpdir(), "tansu-users-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const server = await boot({ dataDir: join(base, "data"), webRoot });
  booted.push(server);
  const { argon2idHasher } = await import("@tansuhq/adapter-node");
  const hasher = argon2idHasher();
  for (const [username, role] of [
    ["ada", "admin"],
    ["eve", "editor"],
    ["vic", "viewer"],
  ] as [string, Role][])
    await createUser(server.database.db, hasher, { username, password: PASSWORD, role });
  return server;
}

async function signIn(server: Booted, username: string): Promise<Record<string, string>> {
  const response = await server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  expect(response.status, username).toBe(200);
  return { cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}

const call = (server: Booted, method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  server.app.request(path, {
    method,
    headers: { ...json, ...headers },
    ...(body === undefined || method === "GET" ? {} : { body: JSON.stringify(body) }),
  });

// The minimum role of every core route under /api/_tansu. A route missing
// here fails the first test, so a new route has to say who may call it.
const ROUTES: Record<string, Role | "public"> = {
  "GET /api/_tansu/setup": "public",
  "POST /api/_tansu/setup": "public",
  "POST /api/_tansu/login": "public",
  "POST /api/_tansu/logout": "public",
  "GET /api/_tansu/me": "viewer",
  "GET /api/_tansu/instance/auth": "admin",
  "GET /api/_tansu/diagnostics": "admin",
  "GET /api/_tansu/invites/:token": "public",
  "POST /api/_tansu/invites/accept": "public",
  "GET /api/_tansu/users": "admin",
  "POST /api/_tansu/users/invites": "admin",
  "PATCH /api/_tansu/users/:id": "admin",
  "GET /api/_tansu/passkeys/availability": "public",
  "GET /api/_tansu/passkeys": "viewer",
  "POST /api/_tansu/passkeys/register/options": "viewer",
  "POST /api/_tansu/passkeys/register": "viewer",
  "PATCH /api/_tansu/passkeys/:id": "viewer",
  "DELETE /api/_tansu/passkeys/:id": "viewer",
  "POST /api/_tansu/passkeys/login/options": "public",
  "POST /api/_tansu/passkeys/login": "public",
  "GET /api/_tansu/totp": "viewer",
  "POST /api/_tansu/totp/start": "viewer",
  "POST /api/_tansu/totp/confirm": "viewer",
  "POST /api/_tansu/totp/disable": "viewer",
  "POST /api/_tansu/login/totp": "public",
  "POST /api/_tansu/password": "viewer",
  "GET /api/_tansu/tokens": "viewer",
  "POST /api/_tansu/tokens": "viewer",
  "DELETE /api/_tansu/tokens/:id": "viewer",
  "GET /api/_tansu/ui": "viewer",
  "GET /api/_tansu/locales/:ns/:lang": "public",
  "GET /api/_tansu/plugins/:id/config": "viewer",
  "PUT /api/_tansu/plugins/:id/config": "editor",
  "GET /api/_tansu/me/preferences/:key": "viewer",
  "PUT /api/_tansu/me/preferences/:key": "viewer",
  "GET /api/_tansu/plugins/catalog": "admin",
  "POST /api/_tansu/plugins/install/check": "admin",
  "GET /api/_tansu/plugins": "admin",
  "POST /api/_tansu/plugins/uninstall": "admin",
  "GET /api/_tansu/plugins/leftovers": "admin",
  "GET /api/_tansu/jobs": "admin",
  "GET /api/_tansu/contracts/priorities": "admin",
  "PUT /api/_tansu/contracts/:id/order": "admin",
  "GET /api/_tansu/backups": "admin",
  "POST /api/_tansu/backups": "admin",
  "PUT /api/_tansu/backups/schedule": "admin",
  "GET /api/_tansu/backups/:name": "admin",
  "GET /api/_tansu/database": "admin",
  "POST /api/_tansu/restore": "admin",
  "GET /api/_tansu/export": "admin",
  "POST /api/_tansu/import": "admin",
  "GET /api/_tansu/instance/updates": "admin",
  "POST /api/_tansu/plugins/purge": "admin",
  "POST /api/_tansu/plugins/disable": "admin",
  "POST /api/_tansu/plugins/enable": "admin",
  "POST /api/_tansu/plugins/install": "admin",
  "GET /api/_tansu/safe-mode": "admin",
};

describe("the core's routes", () => {
  it("each declare the role they need, and enforce it", async () => {
    const server = await start();
    const core = [
      ...new Set(
        server.routes
          .filter(({ method, path }) => method !== "ALL" && path.startsWith("/api/_tansu/"))
          .map(({ method, path }) => `${method} ${path}`),
      ),
    ];
    expect(
      core.filter((route) => !(route in ROUTES)),
      "routes without a declared role",
    ).toEqual([]);
    const sessions = { viewer: await signIn(server, "vic"), editor: await signIn(server, "eve") };
    for (const route of core) {
      const needed = ROUTES[route];
      if (needed === "public") continue;
      const [method = "GET", pattern = ""] = route.split(" ");
      const path = pattern.replace(/:[a-z]+/g, "x");
      expect((await call(server, method, path, {}, {})).status, `${route} without a session`).toBe(401);
      if (needed === "admin")
        for (const role of ["viewer", "editor"] as const)
          expect((await call(server, method, path, sessions[role], {})).status, `${route} as ${role}`).toBe(403);
      if (needed === "editor")
        expect((await call(server, method, path, sessions.viewer, {})).status, `${route} as viewer`).toBe(403);
    }
  });
});

describe("user administration", () => {
  it("lists users, changes a role and disables, revoking the user's session", async () => {
    const server = await start();
    const admin = await signIn(server, "ada");
    const eve = await signIn(server, "eve");
    const list = await call(server, "GET", "/api/_tansu/users", admin);
    const { users } = (await list.json()) as { users: { id: number; username: string; disabled: boolean }[] };
    expect(users.map((user) => user.username)).toEqual(["ada", "eve", "vic"]);
    const eveId = users.find((user) => user.username === "eve")?.id;

    const changed = await call(server, "PATCH", `/api/_tansu/users/${eveId}`, admin, { role: "viewer" });
    expect(((await changed.json()) as { user: { role: string } }).user.role).toBe("viewer");
    expect((await call(server, "GET", "/api/_tansu/me", eve)).status).toBe(401);

    await call(server, "PATCH", `/api/_tansu/users/${eveId}`, admin, { disabled: true });
    const login = await call(server, "POST", "/api/_tansu/login", {}, { username: "eve", password: PASSWORD });
    expect(login.status).toBe(403);
    expect(((await login.json()) as { error: { code: string } }).error.code).toBe("account_disabled");
    const wrong = await call(
      server,
      "POST",
      "/api/_tansu/login",
      {},
      { username: "eve", password: "wrong password!!" },
    );
    expect(wrong.status).toBe(401);
  });

  it("refuses to leave the instance without an enabled admin, and bad changes", async () => {
    const server = await start();
    const admin = await signIn(server, "ada");
    const { user } = (await (await call(server, "GET", "/api/_tansu/me", admin)).json()) as { user: { id: number } };
    const demote = await call(server, "PATCH", `/api/_tansu/users/${user.id}`, admin, { role: "editor" });
    expect(demote.status).toBe(409);
    expect(((await demote.json()) as { error: { code: string } }).error.code).toBe("last_admin");
    expect((await call(server, "PATCH", "/api/_tansu/users/999", admin, { role: "viewer" })).status).toBe(404);
    expect((await call(server, "PATCH", "/api/_tansu/users/abc", admin, { role: "viewer" })).status).toBe(404);
    expect((await call(server, "PATCH", `/api/_tansu/users/${user.id}`, admin, {})).status).toBe(400);
    expect((await call(server, "PATCH", `/api/_tansu/users/${user.id}`, admin, { role: "owner" })).status).toBe(400);
  });

  it("invites a user who picks a name and password and is signed in", async () => {
    const server = await start();
    const admin = await signIn(server, "ada");
    expect((await call(server, "POST", "/api/_tansu/users/invites", admin, { role: "owner" })).status).toBe(422);
    const created = await call(server, "POST", "/api/_tansu/users/invites", admin, { role: "editor" });
    expect(created.status).toBe(201);
    const { token } = (await created.json()) as { token: string };

    const peek = await call(server, "GET", `/api/_tansu/invites/${token}`, {});
    expect(await peek.json()).toEqual({ role: "editor" });
    const taken = await call(
      server,
      "POST",
      "/api/_tansu/invites/accept",
      {},
      { token, username: "ADA", password: PASSWORD },
    );
    expect(taken.status).toBe(409);
    expect((await call(server, "POST", "/api/_tansu/invites/accept", {}, { token })).status).toBe(400);
    const accepted = await call(
      server,
      "POST",
      "/api/_tansu/invites/accept",
      {},
      {
        token,
        username: "zoe",
        password: PASSWORD,
      },
    );
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ user: { username: "zoe", role: "editor" } });
    const cookie = accepted.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    expect((await call(server, "GET", "/api/_tansu/me", { cookie })).status).toBe(200);

    expect((await call(server, "GET", `/api/_tansu/invites/${token}`, {})).status).toBe(404);
    const again = await call(
      server,
      "POST",
      "/api/_tansu/invites/accept",
      {},
      { token, username: "zed", password: PASSWORD },
    );
    expect(again.status).toBe(404);
  });

  it("withdraws the unused invites of an admin who is demoted or disabled", async () => {
    const server = await start();
    const ada = await signIn(server, "ada");
    for (const change of [{ role: "editor" }, { disabled: true }]) {
      expect((await call(server, "PATCH", "/api/_tansu/users/2", ada, { role: "admin", disabled: false })).status).toBe(
        200,
      );
      const eve = await signIn(server, "eve");
      const invited = await call(server, "POST", "/api/_tansu/users/invites", eve, { role: "admin" });
      const { token } = (await invited.json()) as { token: string };
      expect((await call(server, "GET", `/api/_tansu/invites/${token}`, {})).status).toBe(200);
      expect((await call(server, "PATCH", "/api/_tansu/users/2", ada, change)).status).toBe(200);
      const accept = { token, username: "mallory", password: PASSWORD };
      expect((await call(server, "POST", "/api/_tansu/invites/accept", {}, accept)).status).toBe(404);
    }
  });
});

describe("POST /api/_tansu/password", () => {
  const NEW = "another fifteen chars";
  const change = (server: Booted, headers: Record<string, string>, current: string, password: string) =>
    call(server, "POST", "/api/_tansu/password", headers, { current, password });

  it("changes the user's own password, ends their other sessions, tokens and invites, and keeps them signed in", async () => {
    const server = await start();
    const here = await signIn(server, "ada");
    const elsewhere = await signIn(server, "ada");
    const eve = await signIn(server, "eve");
    await call(server, "POST", "/api/_tansu/tokens", here, { name: "laptop", days: 30 });
    const invited = await call(server, "POST", "/api/_tansu/users/invites", here, { role: "admin" });
    const { token } = (await invited.json()) as { token: string };

    const changed = await change(server, here, PASSWORD, NEW);
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ user: { id: 1, username: "ada", role: "admin" } });
    const now = { cookie: changed.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
    expect((await call(server, "GET", "/api/_tansu/me", now)).status).toBe(200);
    for (const old of [here, elsewhere]) expect((await call(server, "GET", "/api/_tansu/me", old)).status).toBe(401);
    expect((await call(server, "GET", "/api/_tansu/me", eve)).status).toBe(200);
    expect(await (await call(server, "GET", "/api/_tansu/tokens", now)).json()).toEqual({ tokens: [] });
    expect((await call(server, "GET", `/api/_tansu/invites/${token}`, {})).status).toBe(404);

    const login = async (password: string) =>
      (await call(server, "POST", "/api/_tansu/login", {}, { username: "ada", password })).status;
    expect(await login(PASSWORD)).toBe(401);
    expect(await login(NEW)).toBe(200);
  });

  it("refuses a wrong current password, counted as a failed login, and a new one too short, which is not", async () => {
    const server = await start();
    const vic = await signIn(server, "vic");
    expect((await call(server, "POST", "/api/_tansu/password", vic, { password: NEW })).status).toBe(400);
    for (let i = 0; i < 6; i++) {
      const short = await change(server, vic, "wrong", "short");
      expect(short.status).toBe(422);
      expect(await short.json()).toMatchObject({ error: { fields: { password: "password" } } });
    }
    for (let i = 0; i < LOGIN_ACCOUNT_LIMIT.limit; i++) {
      const wrong = await change(server, vic, "wrong", NEW);
      expect(wrong.status).toBe(422);
      expect(await wrong.json()).toMatchObject({ error: { fields: { current: "current" } } });
    }
    const locked = await change(server, vic, PASSWORD, NEW);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await call(server, "GET", "/api/_tansu/me", vic)).status).toBe(200);
  });
});
