import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUser, LOGIN_ACCOUNT_LIMIT, LOGIN_ADDRESS_LIMIT } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";

// End to end through boot: the real argon2id hasher, the core's migrations,
// the API mounted behind the server's headers.

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

async function start(publicUrl?: string) {
  const base = mkdtempSync(join(tmpdir(), "tansu-auth-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const server = await boot({ dataDir: join(base, "data"), webRoot, publicUrl });
  booted.push(server);
  const { argon2idHasher } = await import("@tansuhq/adapter-node");
  await createUser(server.database.db, argon2idHasher(), {
    username: "alice",
    password: "correct horse battery",
    role: "editor",
  });
  return server;
}

const login = (server: Booted, username: string, password: string, headers: Record<string, string> = {}) =>
  server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ username, password }),
  });

const cookieOf = (response: Response) => response.headers.get("Set-Cookie")?.split(";")[0] ?? "";

describe("login", () => {
  it("over http sets an HttpOnly, SameSite=Lax session cookie without Secure", async () => {
    const server = await start();
    const response = await login(server, "Alice", "correct horse battery");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: { id: 1, username: "alice", role: "editor" } });
    const cookie = response.headers.get("Set-Cookie") ?? "";
    expect(cookie).toMatch(/^tansu_session=[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
  });

  it("over https adds Secure and the __Host- prefix", async () => {
    const server = await start("https://tansu.example.org");
    const response = await login(server, "alice", "correct horse battery");
    const cookie = response.headers.get("Set-Cookie") ?? "";
    expect(cookie).toMatch(
      /^__Host-tansu_session=[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    const me = await server.app.request("/api/_tansu/me", { headers: { Cookie: cookieOf(response) } });
    expect(me.status).toBe(200);
  });

  it("answers the same error for an unknown user and a wrong password", async () => {
    const server = await start();
    const unknown = await login(server, "mallory", "correct horse battery");
    const wrong = await login(server, "alice", "wrong password");
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await unknown.json()).toEqual(await wrong.json());
    expect(unknown.headers.get("Set-Cookie")).toBeNull();
  });

  it("answers 400 for a body without username and password", async () => {
    const server = await start();
    const response = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not json",
    });
    expect(response.status).toBe(400);
  });

  it("rejects a form post and a cross-site request before checking credentials", async () => {
    const server = await start();
    const form = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "username=alice&password=correct+horse+battery",
    });
    expect(form.status).toBe(415);
    const crossSite = await login(server, "alice", "correct horse battery", { "Sec-Fetch-Site": "cross-site" });
    expect(crossSite.status).toBe(403);
    expect(crossSite.headers.get("Set-Cookie")).toBeNull();
  });
});

describe("rate limiting", () => {
  it(`locks an account after ${LOGIN_ACCOUNT_LIMIT.limit} failures, even for the right password`, async () => {
    const server = await start();
    for (let i = 0; i < LOGIN_ACCOUNT_LIMIT.limit; i++)
      expect((await login(server, "ALICE", `wrong ${i}`)).status).toBe(401);
    const locked = await login(server, "alice", "correct horse battery");
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(((await locked.json()) as { error: { code: string } }).error.code).toBe("too_many_attempts");
  });

  it("locks an unknown username the same way, so a lockout does not reveal whether an account exists", async () => {
    const server = await start();
    for (let i = 0; i < LOGIN_ACCOUNT_LIMIT.limit; i++)
      expect((await login(server, "Mallory", `wrong ${i}`)).status).toBe(401);
    expect((await login(server, "mallory", "anything")).status).toBe(429);
    expect((await login(server, "alice", "correct horse battery")).status).toBe(200);
  });

  it("counts parallel attempts before verifying them", async () => {
    const server = await start();
    const statuses = await Promise.all(
      Array.from({ length: LOGIN_ACCOUNT_LIMIT.limit + 3 }, (_, i) => login(server, "alice", `wrong ${i}`)),
    ).then((responses) => responses.map((r) => r.status));
    expect(statuses.filter((s) => s === 401)).toHaveLength(LOGIN_ACCOUNT_LIMIT.limit);
    expect(statuses.filter((s) => s === 429)).toHaveLength(3);
  });

  it(`limits one address to ${LOGIN_ADDRESS_LIMIT.limit} failures across accounts`, async () => {
    const server = await start();
    for (let i = 0; i < LOGIN_ADDRESS_LIMIT.limit; i++)
      expect((await login(server, `user${i}`, "wrong password")).status).toBe(401);
    expect((await login(server, "alice", "correct horse battery")).status).toBe(429);
  });

  it("clears an account's count on success", async () => {
    const server = await start();
    for (let i = 0; i < LOGIN_ACCOUNT_LIMIT.limit - 1; i++) await login(server, "alice", "wrong");
    expect((await login(server, "alice", "correct horse battery")).status).toBe(200);
    for (let i = 0; i < LOGIN_ACCOUNT_LIMIT.limit - 1; i++) await login(server, "alice", "wrong");
    expect((await login(server, "alice", "correct horse battery")).status).toBe(200);
  });
});

describe("sessions over HTTP", () => {
  it("me answers the user with the cookie and 401 without it; logout revokes", async () => {
    const server = await start();
    const cookie = cookieOf(await login(server, "alice", "correct horse battery"));
    expect((await server.app.request("/api/_tansu/me")).status).toBe(401);
    const me = await server.app.request("/api/_tansu/me", { headers: { Cookie: cookie } });
    expect(await me.json()).toEqual({ user: { id: 1, username: "alice", role: "editor" } });

    const logout = await server.app.request("/api/_tansu/logout", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(logout.status).toBe(204);
    expect(logout.headers.get("Set-Cookie")).toMatch(/^tansu_session=; Max-Age=0; Path=\//);
    expect((await server.app.request("/api/_tansu/me", { headers: { Cookie: cookie } })).status).toBe(401);
  });

  it("logout without a session still clears the cookie", async () => {
    const server = await start();
    const logout = await server.app.request("/api/_tansu/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(logout.status).toBe(204);
  });

  it("an unknown API path answers JSON 404", async () => {
    const server = await start();
    const response = await server.app.request("/api/nothing");
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });
});
