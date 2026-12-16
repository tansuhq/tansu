import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countUsers, createUser, readInstanceSettings } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";

// First boot end to end: the real hasher and migrations, the toy plugins.

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
  delete (globalThis as { seenInstance?: unknown }).seenInstance;
});

const VALID = {
  username: "admin",
  password: "fifteen characters",
  baseCurrency: "JPY",
  language: "it",
  numberLocale: "ja-JP",
  timeZone: "Asia/Tokyo",
};

async function start(dataDir = join(mkdtempSync(join(tmpdir(), "tansu-setup-")), "data")) {
  const webRoot = join(dataDir, "..", "web");
  mkdirSync(webRoot, { recursive: true });
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const server = await boot({ dataDir, webRoot });
  booted.push(server);
  return { server, dataDir };
}

const post = (server: Booted, path: string, body: unknown, headers: Record<string, string> = {}) =>
  server.app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const cookieOf = (response: Response) => ({ Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" });

describe("first-boot setup", () => {
  it("is needed until it creates the admin, who is then signed in", async () => {
    const { server } = await start();
    expect(await (await server.app.request("/api/_tansu/setup")).json()).toEqual({ needed: true });
    const response = await post(server, "/api/_tansu/setup", VALID);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: { id: 1, username: "admin", role: "admin" } });
    const me = await server.app.request("/api/_tansu/me", { headers: cookieOf(response) });
    expect(await me.json()).toEqual({ user: { id: 1, username: "admin", role: "admin" } });
    expect(await (await server.app.request("/api/_tansu/setup")).json()).toEqual({ needed: false, language: "it" });
    expect(await readInstanceSettings(server.database.db)).toEqual({
      baseCurrency: "JPY",
      currencyExponent: 0,
      numberLocale: "ja-JP",
      timeZone: "Asia/Tokyo",
      language: "it",
    });
  });

  it("is refused once an admin exists, before reading the request", async () => {
    const { server } = await start();
    expect((await post(server, "/api/_tansu/setup", VALID)).status).toBe(200);
    const again = await post(server, "/api/_tansu/setup", { ...VALID, username: "mallory" });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: { code: "setup_done", message: "this instance is already set up" } });
    expect((await post(server, "/api/_tansu/setup", { nonsense: true })).status).toBe(409);
    expect(await countUsers(server.database.db)).toBe(1);
  });

  it("creates one admin when two setups race", async () => {
    const { server } = await start();
    const responses = await Promise.all([
      post(server, "/api/_tansu/setup", { ...VALID, username: "first" }),
      post(server, "/api/_tansu/setup", { ...VALID, username: "second" }),
      post(server, "/api/_tansu/setup", { ...VALID, username: "third" }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409, 409]);
    expect(await countUsers(server.database.db)).toBe(1);
  });

  it("answers 422 with a code per invalid field, and writes nothing", async () => {
    const { server } = await start();
    const response = await post(server, "/api/_tansu/setup", {
      ...VALID,
      baseCurrency: "EURO",
      timeZone: "Mars/Olympus_Mons",
      password: "short",
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: {
        code: "validation",
        message: "some fields are not valid",
        fields: { baseCurrency: "currency", timeZone: "timeZone", password: "password" },
      },
    });
    expect(await countUsers(server.database.db)).toBe(0);
    expect(await readInstanceSettings(server.database.db)).toBeNull();
  });

  it("is still needed when users exist but none is an admin", async () => {
    const { server } = await start();
    const { argon2idHasher } = await import("@tansuhq/adapter-node");
    await createUser(server.database.db, argon2idHasher(), {
      username: "viewer",
      password: "fifteen characters",
      role: "viewer",
    });
    expect(await (await server.app.request("/api/_tansu/setup")).json()).toEqual({ needed: true });
  });

  it("hands the new settings to the catalog at once, and to the next boot", async () => {
    const { server, dataDir } = await start();
    const setup = await post(server, "/api/_tansu/setup", VALID);
    const catalog = await server.app.request("/api/_tansu/ui", { headers: cookieOf(setup) });
    expect(((await catalog.json()) as { instance: unknown }).instance).toEqual({
      baseCurrency: "JPY",
      currencyExponent: 0,
      numberLocale: "ja-JP",
      timeZone: "Asia/Tokyo",
    });
    await server.close();
    booted.splice(0);
    const { server: again } = await start(dataDir);
    const login = await post(again, "/api/_tansu/login", { username: "admin", password: "fifteen characters" });
    const next = await again.app.request("/api/_tansu/ui", { headers: cookieOf(login) });
    expect(((await next.json()) as { instance: { baseCurrency: string } }).instance.baseCurrency).toBe("JPY");
  });
});
