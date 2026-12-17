import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkForUpdates, createUser, type PasswordHasher, UPDATE_MANIFEST_URL, writeUpdateCheck } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot, coreVersion } from "../src/boot.ts";

// The update check (M2-22, ADR 0015) against a local manifest: what it
// sends, how it compares, and what it does when the manifest is wrong or
// out of reach.

type Seen = { method: string; url: string; headers: Record<string, string | string[] | undefined> };

const servers: Server[] = [];
const booted: Booted[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  for (const instance of booted.splice(0)) await instance.close();
});

/** A manifest server on a free port that records every request. */
async function manifest(body: string, status = 200) {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    seen.push({ method: request.method ?? "", url: request.url ?? "", headers: request.headers });
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/versions.json`, seen };
}

// Node's own fetch, with no proxy in the way of 127.0.0.1.
const directFetch: typeof fetch = (input, init) => fetch(input, init);
const at = new Date("2026-06-01T04:00:00Z");

describe("checkForUpdates", () => {
  it("names the provisional manifest URL as a constant", () => {
    expect(UPDATE_MANIFEST_URL).toMatch(/^https:\/\/[^?#]+\.json$/);
  });

  it("finds a newer release, and sends nothing about the instance", async () => {
    const { url, seen } = await manifest(
      JSON.stringify({ latest: "0.4.0", notes: "https://github.com/tansuhq/tansu/releases/tag/v0.4.0" }),
    );
    const result = await checkForUpdates({ fetch: directFetch, url, current: "0.3.1", now: () => at });
    expect(result).toEqual({
      checkedAt: "2026-06-01T04:00:00.000Z",
      current: "0.3.1",
      latest: "0.4.0",
      notes: "https://github.com/tansuhq/tansu/releases/tag/v0.4.0",
      status: "newer",
    });
    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request?.method).toBe("GET");
    expect(request?.url).toBe("/versions.json");
    expect(request?.headers["user-agent"]).toBe("tansu");
    expect(request?.headers.cookie).toBeUndefined();
    expect(request?.headers.authorization).toBeUndefined();
    expect(JSON.stringify(request?.headers)).not.toContain("0.3.1");
  });

  it("says when this is the latest release, or newer than the manifest", async () => {
    const { url } = await manifest(JSON.stringify({ latest: "0.3.1" }));
    expect(await checkForUpdates({ fetch: directFetch, url, current: "0.3.1", now: () => at })).toMatchObject({
      status: "current",
      notes: null,
    });
    expect(await checkForUpdates({ fetch: directFetch, url, current: "0.4.0-rc.1", now: () => at })).toMatchObject({
      status: "ahead",
    });
  });

  it("reports a malformed manifest or an unreachable one as a failed check, without throwing", async () => {
    for (const body of [
      "not json",
      JSON.stringify({ latest: "soon" }),
      JSON.stringify({ latest: "1.0.0", notes: "javascript:alert(1)" }),
    ]) {
      const { url } = await manifest(body);
      expect(await checkForUpdates({ fetch: directFetch, url, current: "0.3.1", now: () => at })).toEqual({
        checkedAt: "2026-06-01T04:00:00.000Z",
        current: "0.3.1",
        latest: null,
        notes: null,
        status: "failed",
      });
    }
    const { url: missing } = await manifest("{}", 404);
    expect(await checkForUpdates({ fetch: directFetch, url: missing, current: "0.3.1", now: () => at })).toMatchObject({
      status: "failed",
    });
    expect(
      await checkForUpdates({
        fetch: directFetch,
        url: "http://127.0.0.1:1/versions.json",
        current: "0.3.1",
        now: () => at,
      }),
    ).toMatchObject({ status: "failed" });
  });
});

describe("GET /api/_tansu/instance/updates", () => {
  const hasher: PasswordHasher = {
    hash: async (password) => `plain:${password}`,
    verify: async (password, encoded) => encoded === `plain:${password}`,
  };

  async function start(options: { updateCheck: boolean; url?: string }) {
    const base = mkdtempSync(join(tmpdir(), "tansu-updates-"));
    const webRoot = join(base, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
    const server = await boot({
      dataDir: join(base, "data"),
      webRoot,
      hasher,
      log: () => {},
      updateCheck: options.updateCheck,
      ...(options.url ? { updateManifestUrl: options.url, updateFetch: directFetch } : {}),
    });
    booted.push(server);
    await createUser(server.database.db, hasher, { username: "root", password: "fifteen characters", role: "admin" });
    const login = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "fifteen characters" }),
    });
    const cookie = login.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const read = async () =>
      (await (
        await server.app.request("/api/_tansu/instance/updates", { headers: { Cookie: cookie } })
      ).json()) as Record<string, unknown>;
    return { server, read };
  }

  it("checks once at boot when nothing is stored, and shows the result to the admin", async () => {
    const { url, seen } = await manifest(JSON.stringify({ latest: "99.0.0" }));
    const { read, server } = await start({ updateCheck: true, url });
    await server.updateChecked;
    expect(seen).toHaveLength(1);
    expect(await read()).toMatchObject({ enabled: true, latest: "99.0.0", status: "newer" });
  });

  it("sends nothing when TANSU_UPDATE_CHECK is false", async () => {
    const { url, seen } = await manifest(JSON.stringify({ latest: "99.0.0" }));
    const { read, server } = await start({ updateCheck: false, url });
    await server.updateChecked;
    expect(seen).toHaveLength(0);
    expect(await read()).toMatchObject({ enabled: false, latest: null, status: null, checkedAt: null });
  });
});

describe("the stored check after an upgrade", () => {
  it("is compared again with the version that runs now", async () => {
    const base = mkdtempSync(join(tmpdir(), "tansu-updates-"));
    const webRoot = join(base, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
    const { url } = await manifest(JSON.stringify({ latest: "0.0.1" }));
    const server = await boot({
      dataDir: join(base, "data"),
      webRoot,
      hasher: { hash: async (p) => `plain:${p}`, verify: async (p, e) => e === `plain:${p}` },
      log: () => {},
      updateCheck: true,
      updateManifestUrl: url,
      updateFetch: directFetch,
    });
    booted.push(server);
    await server.updateChecked;
    // An older Tansu stored "newer" for the version that runs now.
    await writeUpdateCheck(server.database.db, {
      checkedAt: "2026-06-01T04:00:00.000Z",
      current: "0.0.0-old",
      latest: coreVersion(),
      notes: null,
      status: "newer",
    });
    await createUser(
      server.database.db,
      { hash: async (p) => `plain:${p}`, verify: async () => true },
      {
        username: "root",
        password: "fifteen characters",
        role: "admin",
      },
    );
    const login = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "fifteen characters" }),
    });
    const cookie = login.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const body = (await (
      await server.app.request("/api/_tansu/instance/updates", { headers: { Cookie: cookie } })
    ).json()) as { status: string; current: string };
    expect(body.current).toBe(coreVersion());
    expect(body.status).toBe("current");
  });
});
