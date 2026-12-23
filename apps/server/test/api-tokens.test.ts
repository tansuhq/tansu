import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { argon2idHasher } from "@tansuhq/adapter-node";
import {
  API_TOKENS_PER_USER,
  changePassword,
  createApiToken,
  createUser,
  type ListedApiToken,
  type Role,
  resolveApiToken,
  SESSION_TOUCH_MS,
  updateUser,
} from "@tansuhq/core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

const PASSWORD = "correct horse battery";
const hasher = argon2idHasher();
const DAY = 24 * 60 * 60 * 1000;

async function start() {
  const base = mkdtempSync(join(tmpdir(), "tansu-tokens-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const server = await boot({ dataDir: join(base, "data"), webRoot });
  booted.push(server);
  const { db } = server.database;
  for (const [username, role] of [
    ["ada", "admin"],
    ["vic", "viewer"],
  ] as [string, Role][])
    await createUser(db, hasher, { username, password: PASSWORD, role });
  const call = async (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    server.app.request(`/api/_tansu${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const login = async (username: string) => {
    const response = await call("POST", "/login", {}, { username, password: PASSWORD });
    return { cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
  };
  return { server, db, call, login };
}
const codeOf = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

describe("API tokens", () => {
  it("are made by any role, shown once, stored as a hash, and revoked by their owner alone", async () => {
    const { db, call, login } = await start();
    const vic = await login("vic");
    const response = await call("POST", "/tokens", vic, { name: " Laptop ", days: 90 });
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { token, ...made } = (await response.json()) as ListedApiToken & { token: string };
    expect(token).toMatch(/^tansu_[A-Za-z0-9_-]{43}$/);
    expect(made).toMatchObject({ name: "Laptop", lastUsedAt: null });
    expect(Date.parse(made.expiresAt ?? "") - Date.parse(made.createdAt)).toBe(90 * DAY);
    expect(await (await call("GET", "/tokens", vic)).json()).toEqual({ tokens: [made] });
    expect(JSON.stringify(await db.all(sql`SELECT * FROM _tansu_api_tokens`))).not.toContain(token);

    const ada = await login("ada");
    expect(await (await call("GET", "/tokens", ada)).json()).toEqual({ tokens: [] });
    expect((await call("DELETE", `/tokens/${made.id}`, ada)).status).toBe(404);
    expect(await resolveApiToken(db, token)).toEqual({ id: 2, username: "vic", role: "viewer" });
    expect((await call("DELETE", `/tokens/${made.id}`, vic)).status).toBe(204);
    expect(await resolveApiToken(db, token)).toBeNull();
    expect(await codeOf(await call("DELETE", `/tokens/${made.id}`, vic))).toBe("no_such_token");
    expect((await call("DELETE", "/tokens/x", vic)).status).toBe(404);
  });

  it("open nothing under /api, and do not make another token", async () => {
    const { db, call } = await start();
    const { token } = await createApiToken(db, 1, { name: "x", days: null });
    for (const headers of [{ Authorization: `Bearer ${token}` }, { cookie: `tansu_session=${token}` }] as Record<
      string,
      string
    >[])
      for (const path of ["/me", "/tokens", "/export"]) expect((await call("GET", path, headers)).status).toBe(401);
    const headers = { Authorization: `Bearer ${token}` };
    expect((await call("POST", "/tokens", headers, { name: "y", days: null })).status).toBe(401);
  });

  it("are refused without a name, with another duration, or past the limit", async () => {
    const { db, call, login } = await start();
    const ada = await login("ada");
    const create = (body: unknown) => call("POST", "/tokens", ada, body);
    expect((await create("text")).status).toBe(400);
    expect((await create({ name: "x" })).status).toBe(400);
    expect(await codeOf(await create({ name: " ", days: 30 }))).toBe("invalid_name");
    expect(await codeOf(await create({ name: "x".repeat(65), days: 30 }))).toBe("invalid_name");
    for (const days of [0, 7, "90"]) expect(await codeOf(await create({ name: "x", days }))).toBe("invalid_days");
    for (let made = 0; made < API_TOKENS_PER_USER; made++) await createApiToken(db, 1, { name: "x", days: 30 });
    const full = await create({ name: "x", days: 30 });
    expect([full.status, await codeOf(full)]).toEqual([409, "too_many_tokens"]);
  });

  it("stop at their end date, while their user is disabled, and at a password change", async () => {
    const { db } = await start();
    const now = new Date("2030-01-01T00:00:00.000Z");
    const later = (ms: number) => new Date(now.getTime() + ms);
    const { token } = await createApiToken(db, 2, { name: "x", days: 30 }, now);
    const { token: lasting } = await createApiToken(db, 2, { name: "y", days: null }, now);
    expect(await resolveApiToken(db, token, later(30 * DAY - 1))).not.toBeNull();
    expect(await resolveApiToken(db, token, later(30 * DAY))).toBeNull();
    expect(await resolveApiToken(db, lasting, later(9999 * DAY))).not.toBeNull();

    await updateUser(db, 2, { role: "editor" });
    expect(await resolveApiToken(db, lasting)).toMatchObject({ role: "editor" });
    await updateUser(db, 2, { disabled: true });
    expect(await resolveApiToken(db, lasting)).toBeNull();
    await updateUser(db, 2, { disabled: false });
    expect(await resolveApiToken(db, lasting)).not.toBeNull();
    await changePassword(db, hasher, 2, "another fifteen chars");
    expect(await resolveApiToken(db, lasting)).toBeNull();
  });

  it("are unknown when malformed or of another scope, and note their last use once a minute", async () => {
    const { db } = await start();
    const now = new Date("2030-01-01T00:00:00.000Z");
    const { token } = await createApiToken(db, 1, { name: "x", days: null }, now);
    const used = async () =>
      (await db.get<{ at: string | null }>(sql`SELECT last_used_at AS at FROM _tansu_api_tokens`))?.at;
    for (const wrong of ["", "tansu_", token.slice(6), `${token}x`, `tansu_${"A".repeat(43)}`])
      expect(await resolveApiToken(db, wrong, now)).toBeNull();
    expect(await used()).toBeNull();
    await resolveApiToken(db, token, now);
    await resolveApiToken(db, token, new Date(now.getTime() + SESSION_TOUCH_MS - 1));
    expect(await used()).toBe(now.toISOString());
    await resolveApiToken(db, token, new Date(now.getTime() + SESSION_TOUCH_MS));
    expect(await used()).toBe("2030-01-01T00:01:00.000Z");
    await db.run(sql`UPDATE _tansu_api_tokens SET scope = 'something:else'`);
    expect(await resolveApiToken(db, token, now)).toBeNull();
  });
});
