import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { Agent, createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPluginCatalog, createUser, type PasswordHasher } from "@tansuhq/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";
import { createInstaller } from "../src/install.ts";
import { npmRunner } from "../src/plugin-tree.ts";
import { readVerified, useEnvironmentProxy } from "../src/registry-access.ts";
import { type FakeRegistry, pluginPackage, startRegistry } from "./registry.ts";

const GOOD = "tansu-plugin-good";
const OTHER = "@acme/tansu-plugin-other";

let registry: FakeRegistry;
beforeAll(async () => {
  registry = await startRegistry([
    { pkg: pluginPackage(GOOD, "1.0.0", {}, { description: "A synthetic plugin" }) },
    { pkg: pluginPackage(GOOD, "1.2.0", {}, { description: "A synthetic plugin" }) },
    { pkg: pluginPackage(OTHER, "0.1.0", { id: "other" }) },
    { pkg: { ...pluginPackage("not-a-plugin", "1.0.0"), keywords: ["finance"] } },
  ]);
}, 60_000);
afterAll(() => registry.close());

const searches = () => registry.requests.filter((path) => path.startsWith("/-/v1/search")).length;

describe("readVerified", () => {
  it("reads package names, and verifies nothing without a well-formed file", () => {
    const dir = mkdtempSync(join(tmpdir(), "tansu-verified-"));
    const lines: string[] = [];
    const file = (name: string, text: string) => {
      writeFileSync(join(dir, name), text);
      return readVerified(join(dir, name), (line) => lines.push(line));
    };
    expect([...file("good.json", JSON.stringify({ packages: [GOOD, OTHER, "../x", 7] }))]).toEqual([GOOD, OTHER]);
    expect(readVerified(join(dir, "missing.json"), (line) => lines.push(line)).size).toBe(0);
    expect(lines).toEqual([]);
    expect(file("broken.json", "{").size).toBe(0);
    expect(file("wrong.json", JSON.stringify({ packages: "all" })).size).toBe(0);
    expect(file("null.json", "null").size).toBe(0);
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ level: "warn" });
  });
});

describe("the catalog against a registry", () => {
  it("lists the keyword's packages at their latest version, verified first, and caches them", async () => {
    let clock = Date.parse("2030-01-01T00:00:00Z");
    const catalog = createPluginCatalog({
      registry: registry.url,
      verified: new Set([OTHER]),
      now: () => new Date(clock),
      log: () => {},
      ttlMs: 60_000,
    });
    const before = searches();
    const list = await catalog.list();
    expect(list?.plugins).toEqual([
      { name: OTHER, version: "0.1.0", description: null, verified: true },
      { name: GOOD, version: "1.2.0", description: "A synthetic plugin", verified: false },
    ]);
    expect(list?.stale).toBe(false);
    await catalog.list();
    expect(searches()).toBe(before + 1);
    clock += 60_000;
    await catalog.list();
    expect(searches()).toBe(before + 2);
  });

  it("serves the last list as stale when the registry goes down, and nothing without one", async () => {
    const down = await startRegistry([{ pkg: pluginPackage(GOOD, "1.0.0") }]);
    let clock = 0;
    const catalog = createPluginCatalog({
      registry: down.url,
      verified: new Set(),
      now: () => new Date(clock),
      log: () => {},
      ttlMs: 1000,
      timeoutMs: 2000,
    });
    expect((await catalog.list())?.plugins).toHaveLength(1);
    await down.close();
    clock += 1000;
    expect(await catalog.list()).toMatchObject({ stale: true, plugins: [{ name: GOOD }] });
    const empty = createPluginCatalog({ registry: down.url, verified: new Set(), log: () => {}, timeoutMs: 2000 });
    expect(await empty.list()).toBeNull();
  }, 30_000);
});

describe("GET /api/_tansu/plugins/catalog", () => {
  const hasher: PasswordHasher = {
    hash: async (password) => `plain:${password}`,
    verify: async (password, encoded) => encoded === `plain:${password}`,
  };
  let server: Booted;
  afterAll(() => server?.close());

  it("lists the catalog with verified.json's marks for an admin", async () => {
    const base = mkdtempSync(join(tmpdir(), "tansu-catalog-boot-"));
    mkdirSync(join(base, "web"));
    writeFileSync(join(base, "web", "index.html"), "<!doctype html><title>t</title>");
    server = await boot({
      dataDir: join(base, "data"),
      webRoot: join(base, "web"),
      hasher,
      log: () => {},
      npmRegistry: registry.url,
      verified: new Set([GOOD]),
    });
    await createUser(server.database.db, hasher, { username: "admin", password: "fifteen characters", role: "admin" });
    const login = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "fifteen characters" }),
    });
    const cookie = login.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const response = await server.app.request("/api/_tansu/plugins/catalog", { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { plugins: { name: string; verified: boolean; installed: unknown }[] };
    expect(body.plugins.map(({ name, verified, installed }) => [name, verified, installed])).toEqual([
      [GOOD, true, null],
      [OTHER, false, null],
    ]);
  });
});

/** A plain HTTP forward proxy that records what it forwards. */
async function startProxy() {
  const seen: string[] = [];
  // Its own agent: the global one sends through this proxy while the test runs.
  const direct = new Agent();
  const proxy: Server = createServer((req, res) => {
    seen.push(req.url ?? "");
    const target = new URL(req.url ?? "");
    const upstream = request(
      {
        host: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method: req.method,
        headers: req.headers,
        agent: direct,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const address = proxy.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return { url, seen, close: () => new Promise<void>((resolve) => proxy.close(() => resolve())) };
}

// The registry here is plain HTTP, so HTTP_PROXY carries it; HTTPS_PROXY
// takes the same path through a CONNECT tunnel, which needs a TLS registry
// this test does not have.
describe("behind a proxy", () => {
  it("changes nothing without a proxy variable", () => {
    expect(useEnvironmentProxy({ NO_PROXY: "example.com" })).toBeTypeOf("function");
  });

  it("sends the catalog's search and an install's npm requests through it", async () => {
    const proxy = await startProxy();
    const restore = useEnvironmentProxy({ HTTP_PROXY: proxy.url, NO_PROXY: "" });
    try {
      const catalog = createPluginCatalog({ registry: registry.url, verified: new Set(), log: () => {} });
      expect((await catalog.list())?.plugins).toHaveLength(2);
      expect(proxy.seen.some((url) => url.startsWith(`${registry.url}-/v1/search`))).toBe(true);
    } finally {
      restore();
    }

    // npm reads the same variables from its environment.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/proxy/i.test(name)),
    ) as NodeJS.ProcessEnv;
    const installer = createInstaller({
      dir: join(mkdtempSync(join(tmpdir(), "tansu-proxy-install-")), "plugins"),
      registry: registry.url,
      npm: npmRunner({ env: { ...env, HTTP_PROXY: proxy.url, NO_PROXY: "" } }),
      backup: async () => "/backups/x.sqlite",
      coreVersion: "0.4.0",
      contracts: new Set(),
      installed: () => [],
      log: () => {},
    });
    const seenBefore = proxy.seen.length;
    expect(await installer.install(GOOD, "1.0.0")).toMatchObject({ ok: true });
    expect(proxy.seen.slice(seenBefore).some((url) => url.includes("/-/tarballs/"))).toBe(true);
    await proxy.close();
  }, 60_000);
});
