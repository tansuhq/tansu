import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/http.ts";
import { pluginAssets } from "../src/plugin-assets.ts";

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "tansu-assets-"));
  const pkg = join(base, "goals");
  mkdirSync(join(pkg, "dist", "pages"), { recursive: true });
  writeFileSync(join(pkg, "dist", "pages", "simulator.js"), "export default function Simulator() {}\n");
  writeFileSync(join(pkg, "dist", "pages", "a b.js"), "export {};\n");
  writeFileSync(join(base, "secret.txt"), "outside\n");
  symlinkSync(join(base, "secret.txt"), join(pkg, "dist", "leak.txt"));
  return { base, pkg, resolve: pluginAssets([{ id: "goals", version: "1.2.0", dir: pkg }]) };
}

describe("pluginAssets", () => {
  it("finds a file of the running version inside the plugin's package", async () => {
    const { resolve } = fixture();
    expect(await resolve("/plugins/goals/1.2.0/dist/pages/simulator.js")).toMatch(/goals\/dist\/pages\/simulator\.js$/);
    expect(await resolve("/plugins/goals/1.2.0/dist/pages/a%20b.js")).toMatch(/goals\/dist\/pages\/a b\.js$/);
  });

  it("refuses another version, another plugin, a directory and a missing file", async () => {
    const { resolve } = fixture();
    for (const path of [
      "/plugins/goals/1.1.0/dist/pages/simulator.js",
      "/plugins/other/1.2.0/dist/pages/simulator.js",
      "/plugins/goals/1.2.0/dist/pages",
      "/plugins/goals/1.2.0/dist/pages/missing.js",
      "/plugins/goals/1.2.0",
      "/plugins/goals/1.2.0/",
      "/plugins/",
      "/assets/index.js",
    ])
      expect(await resolve(path), path).toBeNull();
  });

  it("refuses a path that leaves the package, encoded or through a link", async () => {
    const { resolve } = fixture();
    for (const path of [
      "/plugins/goals/1.2.0/../secret.txt",
      "/plugins/goals/1.2.0/%2e%2e/secret.txt",
      "/plugins/goals/1.2.0/dist/%2e%2e/%2e%2e/secret.txt",
      "/plugins/goals/1.2.0/..%2fsecret.txt",
      "/plugins/goals/1.2.0/dist%2f..%2f..%2fsecret.txt",
      "/plugins/goals/1.2.0/..%5csecret.txt",
      "/plugins/goals/1.2.0/dist/%00",
      "/plugins/goals/1.2.0/dist/%E0%A4%A",
      "/plugins/goals/1.2.0/dist/leak.txt",
      "/plugins/goals/1.2.0/./dist/pages/simulator.js",
      "/plugins/goals/1.2.0//dist/pages/simulator.js",
    ])
      expect(await resolve(path), path).toBeNull();
  });

  it("refuses everything for a package directory that does not exist", async () => {
    const resolve = pluginAssets([{ id: "gone", version: "1.0.0", dir: "/nonexistent/tansu-plugin" }]);
    expect(await resolve("/plugins/gone/1.0.0/index.js")).toBeNull();
  });
});

describe("GET /plugins/<id>/<version>/…", () => {
  function server() {
    const web = mkdtempSync(join(tmpdir(), "tansu-web-"));
    writeFileSync(join(web, "index.html"), '<!doctype html><script type="importmap">{"imports":{}}</script>');
    return createServer({ webRoot: web });
  }

  it("is a 404, never the shell, before boot mounts the assets", async () => {
    const response = await server().app.request("/plugins/goals/1.2.0/dist/pages/simulator.js");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
  });

  it("serves a page bundle as JavaScript under the shell's CSP, revalidated on each load", async () => {
    const { app, mountPluginAssets } = server();
    mountPluginAssets(fixture().resolve);
    const response = await app.request("/plugins/goals/1.2.0/dist/pages/simulator.js");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("content-security-policy")).toContain("script-src 'self' 'sha256-");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toContain("Simulator");
    const head = await app.request("/plugins/goals/1.2.0/dist/pages/simulator.js", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("answers a path outside the package or of another version with a 404", async () => {
    const { app, mountPluginAssets } = server();
    mountPluginAssets(fixture().resolve);
    for (const path of ["/plugins/goals/1.2.0/%2e%2e/secret.txt", "/plugins/goals/1.0.0/dist/pages/simulator.js"]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(404);
    }
  });
});
