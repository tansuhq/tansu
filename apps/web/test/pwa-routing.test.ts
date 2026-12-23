import { describe, expect, it } from "vitest";
import {
  ASSETS_CACHE,
  isPrecached,
  otherPluginVersions,
  PLUGINS_CACHE,
  precacheList,
  routeRequest,
  SHELL_PATH,
  shellCache,
  staleCaches,
} from "../src/pwa/routing.ts";

const ORIGIN = "https://tansu.example";
const precached = new Set(["/", "/assets/index-abc123.js", "/shared/react.js", "/manifest.webmanifest"]);
const get = (path: string, mode = "cors") => ({ method: "GET", url: `${ORIGIN}${path}`, mode });
const route = (request: { method: string; url: string; mode: string }) => routeRequest(request, ORIGIN, precached);

describe("routeRequest", () => {
  it("never answers /api, /mcp, /health or /ready, whatever the method or mode", () => {
    for (const path of ["/api", "/api/_tansu/catalog", "/api/greeting/names?x=1", "/mcp", "/health", "/ready"]) {
      expect(route(get(path))).toEqual({ kind: "network" });
      expect(route(get(path, "navigate"))).toEqual({ kind: "network" });
    }
  });

  it("leaves writes and other origins to the network", () => {
    expect(route({ method: "POST", url: `${ORIGIN}/assets/index-abc123.js`, mode: "cors" })).toEqual({
      kind: "network",
    });
    expect(route({ method: "HEAD", url: `${ORIGIN}/`, mode: "navigate" })).toEqual({ kind: "network" });
    expect(route({ method: "GET", url: "https://elsewhere.example/assets/index-abc123.js", mode: "cors" })).toEqual({
      kind: "network",
    });
  });

  it("answers a precached file from the precache, by path", () => {
    expect(route(get("/assets/index-abc123.js"))).toEqual({ kind: "precached", path: "/assets/index-abc123.js" });
    expect(route(get("/shared/react.js"))).toEqual({ kind: "precached", path: "/shared/react.js" });
    expect(route(get("/manifest.webmanifest?v=2"))).toEqual({ kind: "precached", path: "/manifest.webmanifest" });
  });

  it("answers every client-side route with the precached shell", () => {
    for (const path of ["/", "/settings/sidebar", "/p/greeting/names?page=2", "/invite/abc"])
      expect(route(get(path, "navigate"))).toEqual({ kind: "precached", path: SHELL_PATH });
  });

  it("does not turn a navigation to a missing file into the shell", () => {
    expect(route(get("/missing.js", "navigate"))).toEqual({ kind: "network" });
  });

  it("caches hashed build files that are not precached, such as other font subsets", () => {
    expect(route(get("/assets/inter-cyrillic-400-normal-9f8e.woff2"))).toEqual({ kind: "immutable" });
  });

  it("caches a plugin's assets by the version in their path", () => {
    expect(route(get("/plugins/greeting-consumer/0.3.1/dist/page.js"))).toEqual({
      kind: "plugin",
      id: "greeting-consumer",
      version: "0.3.1",
    });
    expect(route(get("/plugins/greeting-consumer/0.3.1"))).toEqual({ kind: "network" });
    expect(route(get("/plugins/greeting-consumer"))).toEqual({ kind: "network" });
  });

  it("leaves anything else to the network", () => {
    expect(route(get("/favicon.ico"))).toEqual({ kind: "network" });
  });
});

describe("otherPluginVersions", () => {
  it("names the cached files of the same plugin at another version, and nothing else", () => {
    const cached = [
      `${ORIGIN}/plugins/greeting-consumer/0.3.0/dist/page.js`,
      `${ORIGIN}/plugins/greeting-consumer/0.3.1/dist/page.js`,
      `${ORIGIN}/plugins/greeting-consumer-extra/0.1.0/page.js`,
      `${ORIGIN}/plugins/greeting-provider/0.3.0/page.js`,
      "not a url",
    ];
    expect(otherPluginVersions(cached, "greeting-consumer", "0.3.1")).toEqual([
      `${ORIGIN}/plugins/greeting-consumer/0.3.0/dist/page.js`,
    ]);
  });
});

describe("staleCaches", () => {
  it("drops every other shell version and the runtime asset cache, and keeps plugins", () => {
    expect(
      staleCaches([shellCache("v1"), shellCache("v2"), ASSETS_CACHE, PLUGINS_CACHE, "someone-else"], "v2"),
    ).toEqual([shellCache("v1"), ASSETS_CACHE]);
  });
});

describe("precacheList", () => {
  it("lists the shell, its build files and the latin font subsets, as paths", () => {
    expect(
      precacheList([
        "index.html",
        "assets/index-abc123.js",
        "assets/index-abc123.js.map",
        "assets/index-d4e5.css",
        "assets/inter-latin-400-normal-1a2b.woff2",
        "assets/inter-latin-ext-400-normal-3c4d.woff2",
        "assets/inter-cyrillic-400-normal-5e6f.woff2",
        "assets/inter-400-normal-7a8b.woff2",
        "shared/react.js",
        "manifest.webmanifest",
        "icon.svg",
        "sw.js",
      ]),
    ).toEqual([
      "/",
      "/assets/index-abc123.js",
      "/assets/index-d4e5.css",
      "/assets/inter-latin-400-normal-1a2b.woff2",
      "/icon.svg",
      "/manifest.webmanifest",
      "/shared/react.js",
    ]);
  });

  it("refuses a build without the shell", () => {
    expect(() => precacheList(["assets/index-abc123.js"])).toThrow(/index\.html/);
  });

  it("agrees with isPrecached on each file", () => {
    expect(isPrecached("assets/x.js")).toBe(true);
    expect(isPrecached("assets/x.woff")).toBe(false);
    expect(isPrecached("assets/x-latin-400.woff")).toBe(true);
  });
});
