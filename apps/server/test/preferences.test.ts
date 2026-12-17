import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUser, type PasswordHasher, type Role, readPreference, writePreference } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";

// Per-user preferences end to end (M2-17): the Home layout, through the real server.

const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};
const json = { "Content-Type": "application/json" };

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

async function start() {
  const base = mkdtempSync(join(tmpdir(), "tansu-preferences-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const server = await boot({ dataDir: join(base, "data"), webRoot, hasher, log: () => {} });
  booted.push(server);
  return server;
}

async function session(server: Booted, username: string, role: Role) {
  const user = await createUser(server.database.db, hasher, { username, password: "fifteen characters", role });
  const response = await server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ username, password: "fifteen characters" }),
  });
  return { id: user.id, headers: { ...json, Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" } };
}

const HOME = { version: 1, items: [{ plugin: "greeting-consumer", widget: "served", w: 4, h: 1 }] };

describe("preferences", () => {
  it("keep each user's Home layout apart, viewers included", async () => {
    const server = await start();
    const vic = await session(server, "vic", "viewer");
    const ada = await session(server, "ada", "admin");
    const get = (who: typeof vic) => server.app.request("/api/_tansu/me/preferences/home", { headers: who.headers });

    expect(await (await get(vic)).json()).toEqual({ value: null });
    const saved = await server.app.request("/api/_tansu/me/preferences/home", {
      method: "PUT",
      headers: vic.headers,
      body: JSON.stringify({ value: HOME }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ value: HOME });
    expect(await (await get(vic)).json()).toEqual({ value: HOME });
    expect(await (await get(ada)).json()).toEqual({ value: null });
  });

  it("store the sidebar's order and hidden entries under nav", async () => {
    const server = await start();
    const vic = await session(server, "vic", "viewer");
    const nav = { version: 1, order: ["notes/notes", "goals/goals"], hidden: ["goals/goals"] };
    const saved = await server.app.request("/api/_tansu/me/preferences/nav", {
      method: "PUT",
      headers: vic.headers,
      body: JSON.stringify({ value: nav }),
    });
    expect(saved.status).toBe(200);
    const read = await server.app.request("/api/_tansu/me/preferences/nav", { headers: vic.headers });
    expect(await read.json()).toEqual({ value: nav });
  });

  it("store each user's theme under theme, and refuse an id that is not one", async () => {
    const server = await start();
    const vic = await session(server, "vic", "viewer");
    const put = (value: unknown) =>
      server.app.request("/api/_tansu/me/preferences/theme", {
        method: "PUT",
        headers: vic.headers,
        body: JSON.stringify({ value }),
      });
    expect((await put({ version: 1, theme: "harbour" })).status).toBe(200);
    const read = await server.app.request("/api/_tansu/me/preferences/theme", { headers: vic.headers });
    expect(await read.json()).toEqual({ value: { version: 1, theme: "harbour" } });
    expect((await put({ version: 1, theme: "../x" })).status).toBe(400);
    expect((await put({ version: 1, theme: "harbour", css: "x" })).status).toBe(400);
  });

  it("refuse an invalid layout and an unknown key", async () => {
    const server = await start();
    const vic = await session(server, "vic", "viewer");
    const put = (path: string, body: string) =>
      server.app.request(`/api/_tansu/me/preferences/${path}`, { method: "PUT", headers: vic.headers, body });
    const twice = await put("home", JSON.stringify({ value: { version: 1, items: [HOME.items[0], HOME.items[0]] } }));
    expect(twice.status).toBe(400);
    expect(await twice.json()).toEqual({
      error: { code: "invalid_input", message: "items.1: greeting-consumer/served is on Home twice" },
    });
    expect((await put("home", "not json")).status).toBe(400);
    expect((await put("home", JSON.stringify({ value: { version: 1 } }))).status).toBe(400);
    const unknown = await put("config", JSON.stringify({ value: {} }));
    expect(unknown.status).toBe(404);
    expect((await server.app.request("/api/_tansu/me/preferences/language", { headers: vic.headers })).status).toBe(
      404,
    );
    expect((await server.app.request("/api/_tansu/me/preferences/toString", { headers: vic.headers })).status).toBe(
      404,
    );
  });

  it("read a stored value that no longer passes as null, and replace it on the next save", async () => {
    const server = await start();
    const vic = await session(server, "vic", "viewer");
    await writePreference(server.database.db, vic.id, "home", { version: 0, widgets: "old shape" }, new Date());
    const read = await server.app.request("/api/_tansu/me/preferences/home", { headers: vic.headers });
    expect(await read.json()).toEqual({ value: null });
    await server.app.request("/api/_tansu/me/preferences/home", {
      method: "PUT",
      headers: vic.headers,
      body: JSON.stringify({ value: HOME }),
    });
    expect(await readPreference(server.database.db, vic.id, "home")).toEqual(HOME);
  });

  it("store under keys that cannot clash with a plugin's settings", async () => {
    const server = await start();
    const db = server.database.db;
    for (const key of ["config", "Home", "home/x", "", "a".repeat(33)]) {
      await expect(readPreference(db, 1, key)).rejects.toThrow(/not a preference key/);
      await expect(writePreference(db, 1, key, {}, new Date())).rejects.toThrow(/not a preference key/);
    }
  });
});
