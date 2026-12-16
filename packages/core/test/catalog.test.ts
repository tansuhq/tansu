import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { ApiEnv } from "../src/auth/http.ts";
import {
  CATALOG_TTL_MS,
  type CatalogOptions,
  catalogEntry,
  catalogRoutes,
  createPluginCatalog,
  searchUrl,
} from "../src/plugins/catalog.ts";

const REGISTRY = "https://registry.example/";

const object = (name: string, extra: Record<string, unknown> = {}) => ({
  package: { name, version: "1.0.0", description: `${name} does things`, keywords: ["tansu-plugin"], ...extra },
});

type Answer = { status?: number; objects?: unknown[] } | Error;

/** A fetch that answers each call with the next of `answers` and records the URLs. */
function scripted(answers: Answer[]) {
  const urls: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    const answer = answers.shift() ?? new Error("no answer left");
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify({ objects: answer.objects }), { status: answer.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { fetch, urls };
}

function catalog(answers: Answer[], options: Partial<CatalogOptions> = {}) {
  let clock = Date.parse("2030-01-01T00:00:00Z");
  const lines: string[] = [];
  const { fetch, urls } = scripted(answers);
  const instance = createPluginCatalog({
    registry: REGISTRY,
    verified: new Set(["tansu-plugin-good"]),
    fetch,
    now: () => new Date(clock),
    log: (line) => lines.push(line),
    ...options,
  });
  return { instance, urls, lines, advance: (ms: number) => (clock += ms) };
}

describe("catalogEntry", () => {
  const verified = new Set(["a"]);

  it("reads a search result's package and marks verified names", () => {
    expect(catalogEntry(object("a"), verified)).toEqual({
      name: "a",
      version: "1.0.0",
      description: "a does things",
      verified: true,
    });
    expect(catalogEntry(object("@x/b", { description: "" }), verified)).toMatchObject({
      name: "@x/b",
      description: null,
      verified: false,
    });
    expect(catalogEntry(object("c", { description: "d".repeat(1000) }), verified)?.description).toHaveLength(300);
  });

  it("skips what is not a plugin package", () => {
    for (const bad of [
      null,
      {},
      { package: null },
      object("../x"),
      object("x", { version: 1 }),
      object("x", { version: "" }),
      object("x", { keywords: ["other"] }),
      object("x", { keywords: undefined }),
    ])
      expect(catalogEntry(bad, verified)).toBeNull();
  });
});

describe("createPluginCatalog", () => {
  it("searches by keyword, lists verified plugins first and caches the answer", async () => {
    const { instance, urls } = catalog([
      { objects: [object("tansu-plugin-zed"), object("tansu-plugin-good"), object("not-a-plugin", { keywords: [] })] },
    ]);
    const first = await instance.list();
    expect(urls).toEqual([searchUrl(REGISTRY, 0)]);
    expect(urls[0]).toBe(`${REGISTRY}-/v1/search?text=keywords:tansu-plugin&size=250&from=0`);
    expect(first).toEqual({
      plugins: [
        { name: "tansu-plugin-good", version: "1.0.0", description: "tansu-plugin-good does things", verified: true },
        { name: "tansu-plugin-zed", version: "1.0.0", description: "tansu-plugin-zed does things", verified: false },
      ],
      fetchedAt: "2030-01-01T00:00:00.000Z",
      stale: false,
    });
    expect(await instance.list()).toEqual(first);
    expect(urls).toHaveLength(1);
  });

  it("reads further pages until one comes back short, up to the cap", async () => {
    const page = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => object(`${prefix}-${String(i).padStart(3, "0")}`));
    const { instance, urls } = catalog([{ objects: page("a", 250) }, { objects: [...page("a", 3), ...page("b", 2)] }]);
    expect((await instance.list())?.plugins).toHaveLength(252);
    expect(urls[1]).toBe(searchUrl(REGISTRY, 250));

    const capped = catalog([{ objects: page("c", 250) }, { objects: page("d", 250) }], { maxEntries: 300 });
    expect((await capped.instance.list())?.plugins).toHaveLength(500);
    expect(capped.urls).toEqual([searchUrl(REGISTRY, 0), searchUrl(REGISTRY, 250, 50)]);
  });

  it("asks again after the cache expires, and serves the old list marked stale when that fails", async () => {
    const { instance, urls, lines, advance } = catalog([
      { objects: [object("tansu-plugin-good")] },
      new TypeError("fetch failed"),
      { status: 500 },
      { objects: "nope" as unknown as unknown[] },
      { objects: [] },
      { objects: [] },
    ]);
    await instance.list();
    advance(CATALOG_TTL_MS);
    const stale = await instance.list();
    expect(stale).toMatchObject({ stale: true, fetchedAt: "2030-01-01T00:00:00.000Z" });
    expect(stale?.plugins).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toEqual({
      level: "warn",
      message: "plugin catalog refresh failed",
      error: "TypeError",
      stale: true,
    });
    expect((await instance.list())?.stale).toBe(true);
    expect((await instance.list())?.stale).toBe(true);
    expect(await instance.list()).toMatchObject({ plugins: [], stale: false });
    expect(urls).toHaveLength(6);
  });

  it("searches the plain word when the qualified search finds nothing, as on Verdaccio", async () => {
    const verdaccio = {
      package: { name: "tansu-plugin-good", "dist-tags": { latest: "2.0.0" }, keywords: ["tansu-plugin"] },
    };
    const { instance, urls } = catalog([{ objects: [] }, { objects: [verdaccio] }]);
    expect((await instance.list())?.plugins).toEqual([
      { name: "tansu-plugin-good", version: "2.0.0", description: null, verified: true },
    ]);
    expect(urls).toEqual([searchUrl(REGISTRY, 0), `${REGISTRY}-/v1/search?text=tansu-plugin&size=250&from=0`]);
  });

  it("answers null when the registry fails and nothing is cached", async () => {
    const { instance, lines } = catalog([new Error("down")]);
    expect(await instance.list()).toBeNull();
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ error: "Error", stale: false });
  });

  it("shares one refresh between concurrent callers", async () => {
    const { instance, urls } = catalog([{ objects: [object("tansu-plugin-good")] }]);
    const [a, b] = await Promise.all([instance.list(), instance.list()]);
    expect(a).toEqual(b);
    expect(urls).toHaveLength(1);
  });
});

describe("catalogRoutes", () => {
  function app(role: "admin" | "viewer", answers: Answer[]) {
    const api = new Hono<ApiEnv>();
    api.use((c, next) => {
      c.set("user", { id: 1, username: "u", role });
      return next();
    });
    catalogRoutes(api, catalog(answers).instance, () => new Map([["tansu-plugin-good", "0.9.0"]]));
    return api;
  }

  it("lists the catalog with each installed version, for admins only", async () => {
    const response = await app("admin", [
      { objects: [object("tansu-plugin-good"), object("tansu-plugin-zed")] },
    ]).request("/_tansu/plugins/catalog");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { plugins: { name: string; installed: string | null }[] };
    expect(body.plugins.map(({ name, installed }) => [name, installed])).toEqual([
      ["tansu-plugin-good", "0.9.0"],
      ["tansu-plugin-zed", null],
    ]);
    expect((await app("viewer", []).request("/_tansu/plugins/catalog")).status).toBe(403);
  });

  it("answers 502 when the registry fails with nothing cached", async () => {
    const response = await app("admin", [new Error("down")]).request("/_tansu/plugins/catalog");
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: { code: "registry_unreachable", message: "the plugin registry cannot be reached" },
    });
  });
});
