import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi, createUser, type Role, updateUser } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

const hasher = {
  hash: async (password: string) => `plain:${password}`,
  verify: async (password: string, hash: string) => hash === `plain:${password}`,
};
const TRUSTED = { header: "remote-user", proxies: ["172.18.0.0/16", "fd00:1::/64"] };

async function start(trustedHeader: typeof TRUSTED | null = TRUSTED, trustedProxies: readonly string[] = []) {
  const base = mkdtempSync(join(tmpdir(), "tansu-trusted-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const server = await boot({ dataDir: join(base, "data"), webRoot, hasher, trustedHeader, trustedProxies });
  booted.push(server);
  for (const [username, role] of [
    ["ada", "admin"],
    ["eve", "editor"],
  ] as [string, Role][])
    await createUser(server.database.db, hasher, { username, password: "a long enough password", role });
  return server;
}

/** A request as it arrives on a socket from `peer`, with `headers`. */
const from = (server: Booted, peer: string, path: string, headers: Record<string, string> = {}) =>
  server.app.request(path, { headers }, { incoming: { socket: { remoteAddress: peer } } });

describe("the trusted-header mode", () => {
  it("signs in the named user from a proxy inside the CIDRs, IPv4, mapped IPv4 and IPv6", async () => {
    const server = await start();
    for (const peer of ["172.18.0.3", "::ffff:172.18.4.4", "fd00:1::9"]) {
      const response = await from(server, peer, "/api/_tansu/me", { "Remote-User": "ADA" });
      expect(response.status, peer).toBe(200);
      expect(await response.json(), peer).toEqual({ user: { id: expect.any(Number), username: "ada", role: "admin" } });
    }
  });

  it("drops the header from anywhere else, before any route reads it", async () => {
    const server = await start();
    for (const peer of ["172.19.0.3", "10.0.0.1", "fd00:2::1", "::1"]) {
      const response = await from(server, peer, "/api/_tansu/me", { "Remote-User": "ada" });
      expect(response.status, peer).toBe(401);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("unauthenticated");
    }
    // A request with no socket behind it has no peer: never trusted.
    expect((await server.app.request("/api/_tansu/me", { headers: { "Remote-User": "ada" } })).status).toBe(401);
  });

  it("hides the dropped header from every later route, a plugin's included", async () => {
    const server = await start();
    type Env = { peer: string };
    const api = createApi({
      db: server.database.db,
      hasher,
      secure: false,
      trustedHeader: TRUSTED,
      clientAddress: (c) => (c.env as Env | undefined)?.peer,
    });
    // Stands in for a plugin's route: it reads the header it is handed.
    api.get("/echo", (c) => c.text(c.req.header("Remote-User") ?? "(none)"));
    const echo = async (peer: string) =>
      (await api.request("/api/echo", { headers: { "Remote-User": "ada" } }, { peer })).text();
    expect(await echo("10.0.0.1")).toBe("(none)");
    expect(await echo("172.18.0.3")).toBe("ada");
  });

  it("answers 401 for an unknown or disabled user, and never creates one", async () => {
    const server = await start();
    const unknown = await from(server, "172.18.0.3", "/api/_tansu/me", { "Remote-User": "mallory" });
    expect(unknown.status).toBe(401);
    expect(((await unknown.json()) as { error: { code: string } }).error.code).toBe("unknown_user");
    const users = await from(server, "172.18.0.3", "/api/_tansu/users", { "Remote-User": "ada" });
    expect(((await users.json()) as { users: { username: string }[] }).users.map((u) => u.username)).toEqual([
      "ada",
      "eve",
    ]);
    const eveId = (
      (await (await from(server, "172.18.0.3", "/api/_tansu/users", { "Remote-User": "ada" })).json()) as {
        users: { id: number; username: string }[];
      }
    ).users.find((u) => u.username === "eve")?.id;
    await updateUser(server.database.db, eveId ?? 0, { disabled: true });
    expect((await from(server, "172.18.0.3", "/api/_tansu/me", { "Remote-User": "eve" })).status).toBe(401);
  });

  it("leaves requests without the header to the session cookie", async () => {
    const server = await start();
    const login = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "eve", password: "a long enough password" }),
    });
    const cookie = login.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const response = await from(server, "172.18.0.3", "/api/_tansu/me", { cookie });
    expect(((await response.json()) as { user: { username: string } }).user.username).toBe("eve");
  });

  it("shows the effective configuration to an admin", async () => {
    const on = await start();
    const answer = await from(on, "172.18.0.3", "/api/_tansu/instance/auth", { "Remote-User": "ada" });
    expect(await answer.json()).toEqual({
      trustedHeader: { header: "remote-user", proxies: ["172.18.0.0/16", "fd00:1::/64"] },
      passkeys: { enabled: false, reason: "no_public_url" },
    });
    expect((await from(on, "172.18.0.3", "/api/_tansu/instance/auth", { "Remote-User": "eve" })).status).toBe(403);
    const off = await start(null);
    // With the mode off, the header means nothing at all.
    expect((await from(off, "172.18.0.3", "/api/_tansu/me", { "Remote-User": "ada" })).status).toBe(401);
  });
});

describe("the limit on failed logins behind a proxy", () => {
  const PROXY = "172.18.0.3";
  const attempt = (server: Booted, peer: string, forwarded: string, username: string, password: string) =>
    server.app.request(
      "/api/_tansu/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": forwarded },
        body: JSON.stringify({ username, password }),
      },
      { incoming: { socket: { remoteAddress: peer } } },
    );
  const flood = async (server: Booted, peer: string, forwarded: (i: number) => string) => {
    for (let i = 0; i < 20; i++) await attempt(server, peer, forwarded(i), `nobody-${i}`, "wrong wrong wrong");
  };
  const RIGHT = "a long enough password";

  it("counts each visitor of a listed proxy apart, with or without the trusted header", async () => {
    for (const header of [TRUSTED, null]) {
      const server = await start(header, ["172.18.0.0/16"]);
      await flood(server, PROXY, () => "203.0.113.5");
      expect((await attempt(server, PROXY, "203.0.113.5", "ada", RIGHT)).status).toBe(429);
      // What a visitor writes in the header is on the left of what the proxy adds.
      expect((await attempt(server, PROXY, "198.51.100.7, 203.0.113.5", "ada", RIGHT)).status).toBe(429);
      expect((await attempt(server, PROXY, "198.51.100.7", "ada", RIGHT)).status).toBe(200);
    }
  });

  it("does not believe a visitor who is no listed proxy", async () => {
    const server = await start(null, ["172.18.0.0/16"]);
    await flood(server, "203.0.113.5", (i) => `198.51.100.${i}`);
    expect((await attempt(server, "203.0.113.5", "198.51.100.99", "ada", RIGHT)).status).toBe(429);
  });

  it("signs nobody in by header when only the proxies are listed", async () => {
    const server = await start(null, ["172.18.0.0/16"]);
    expect((await from(server, PROXY, "/api/_tansu/me", { "Remote-User": "ada" })).status).toBe(401);
  });
});
