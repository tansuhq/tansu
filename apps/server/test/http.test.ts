import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createServer, inlineScriptHashes } from "../src/http.ts";

const IMPORT_MAP = '{"imports":{"react":"/assets/react.js"}}';
const BOOTSTRAP = "document.documentElement.dataset.theme='default';";
const INDEX = `<!doctype html>
<html lang="en">
  <head>
    <script type="importmap">${IMPORT_MAP}</script>
    <script>${BOOTSTRAP}</script>
    <script type="module" crossorigin src="/assets/index-abc123.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>
`;

function webRoot(index = INDEX) {
  const root = mkdtempSync(join(tmpdir(), "tansu-web-"));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "index.html"), index);
  writeFileSync(join(root, "assets", "index-abc123.js"), "console.log('shell');\n");
  writeFileSync(join(root, "assets", "style-abc123.css"), "body{}\n");
  writeFileSync(join(root, "favicon.svg"), "<svg/>");
  return root;
}

const sha = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

describe("inlineScriptHashes", () => {
  it("hashes every inline script, the import map included, and skips external ones", () => {
    expect(inlineScriptHashes(INDEX)).toEqual([sha(IMPORT_MAP), sha(BOOTSTRAP)]);
    expect(inlineScriptHashes("<script src='/a.js'></script>")).toEqual([]);
  });

  it("ends a script where a browser does", () => {
    for (const end of ["</script >", "</SCRIPT\n>", "</script/>", '</script a="b">'])
      expect(inlineScriptHashes(`<script>one()${end}<script>two()</script>`), end).toEqual([
        sha("one()"),
        sha("two()"),
      ]);
    expect(inlineScriptHashes("<script>one('</scripts>')</script>")).toEqual([sha("one('</scripts>')")]);
  });

  it("stays fast on many end tags left open", () => {
    const started = performance.now();
    inlineScriptHashes(`<script>${"</script\t".repeat(100_000)}`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("security headers", () => {
  it("puts the CSP and the other headers on HTML, with every inline script hashed", async () => {
    const { app } = createServer({ webRoot: webRoot() });
    const response = await app.request("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toBe(
      [
        "default-src 'self'",
        `script-src 'self' ${sha(IMPORT_MAP)} ${sha(BOOTSTRAP)}`,
        "style-src 'self' 'unsafe-inline'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        "connect-src 'self'",
      ].join("; "),
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
    expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(response.headers.get("permissions-policy")).toContain("camera=()");
    expect(response.headers.get("cache-control")).toBe("no-cache");
  });

  it("marks API, health and readiness responses no-store, with the same headers", async () => {
    const { app } = createServer({ webRoot: webRoot() });
    for (const path of ["/health", "/ready", "/api/nothing"]) {
      const response = await app.request(path);
      expect(response.headers.get("cache-control"), path).toBe("no-store");
      expect(response.headers.get("content-security-policy"), path).toContain("default-src 'self'");
      expect(response.headers.get("x-content-type-options"), path).toBe("nosniff");
    }
  });

  it("caches hashed assets for good", async () => {
    const { app } = createServer({ webRoot: webRoot() });
    const response = await app.request("/assets/index-abc123.js");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/javascript/);
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await response.text()).toBe("console.log('shell');\n");
  });
});

describe("health and readiness", () => {
  it("answers /health at once and /ready 503 until marked ready, then 200", async () => {
    const { app, markReady } = createServer({ webRoot: webRoot() });
    expect((await app.request("/health")).status).toBe(200);
    expect(await (await app.request("/health")).json()).toEqual({ status: "ok" });
    const before = await app.request("/ready");
    expect(before.status).toBe(503);
    expect(await before.json()).toEqual({ status: "starting" });
    markReady();
    const after = await app.request("/ready");
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual({ status: "ready" });
  });
});

describe("the shell", () => {
  it("serves files from the build and falls back to index.html for client routes", async () => {
    const { app } = createServer({ webRoot: webRoot() });
    expect(await (await app.request("/favicon.svg")).text()).toBe("<svg/>");
    for (const path of ["/settings", "/p/expenses/overview", "/deep/link/"]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(200);
      expect(await response.text(), path).toBe(INDEX);
    }
  });

  it("answers HEAD like GET without a body", async () => {
    const { app } = createServer({ webRoot: webRoot() });
    const response = await app.request("/settings", { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });

  it("does not answer a missing file with the shell", async () => {
    const { app } = createServer({ webRoot: webRoot() });
    const response = await app.request("/assets/missing-123.js");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
  });

  it("never serves a file outside the build directory", async () => {
    const root = webRoot();
    writeFileSync(join(root, "..", "secret.txt"), "nope");
    const { app } = createServer({ webRoot: root });
    for (const path of [
      "/../secret.txt",
      "/%2e%2e/secret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/%2e%2e%5csecret.txt",
    ]) {
      const response = await app.request(path);
      expect(await response.text(), path).not.toBe("nope");
    }
  });

  it("refuses other methods on shell paths with JSON 404", async () => {
    const { app } = createServer({ webRoot: webRoot() });
    const response = await app.request("/settings", { method: "POST" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "no such file or endpoint" } });
  });
});

describe("static files over the wire", () => {
  const long = `${"console.log('a drawer');\n".repeat(200)}`;
  const withLong = () => {
    const root = webRoot(INDEX.replace("<body>", `<body><!--${"x".repeat(2000)}-->`));
    writeFileSync(join(root, "assets", "long-abc123.js"), long);
    writeFileSync(join(root, "icon.png"), Buffer.alloc(3000));
    return createServer({ webRoot: root }).app;
  };
  const gunzip = async (response: Response) => gunzipSync(Buffer.from(await response.arrayBuffer())).toString();

  it("gzips scripts and the shell for a browser that takes it, and nobody else", async () => {
    const app = withLong();
    for (const path of ["/assets/long-abc123.js", "/settings"]) {
      const plain = await app.request(path);
      expect(plain.headers.get("content-encoding"), path).toBeNull();
      expect(plain.headers.get("vary"), path).toBe("Accept-Encoding");
      const gzipped = await app.request(path, { headers: { "Accept-Encoding": "gzip, br" } });
      expect(gzipped.headers.get("content-encoding"), path).toBe("gzip");
      expect(await gunzip(gzipped), path).toBe(await plain.text());
    }
  });

  it("leaves small files and images as they are, and never compresses an API answer", async () => {
    const app = withLong();
    for (const path of ["/favicon.svg", "/icon.png", "/health", "/api/nothing"]) {
      const response = await app.request(path, { headers: { "Accept-Encoding": "gzip" } });
      expect(response.headers.get("content-encoding"), path).toBeNull();
    }
  });

  it("answers 304 with no body when the browser's copy is still good", async () => {
    const app = withLong();
    for (const path of ["/favicon.svg", "/settings"]) {
      const etag = (await app.request(path)).headers.get("etag") ?? "";
      expect(etag, path).toMatch(/^W\/"[\w-]{27}"$/);
      const again = await app.request(path, { headers: { "If-None-Match": etag } });
      expect(again.status, path).toBe(304);
      expect(await again.text(), path).toBe("");
      expect(again.headers.get("content-security-policy"), path).toContain("default-src 'self'");
      expect((await app.request(path, { headers: { "If-None-Match": '"other"' } })).status, path).toBe(200);
    }
  });
});

describe("the API surface", () => {
  it("answers /api with JSON 503 until boot mounts the API, never the shell", async () => {
    const { app } = createServer({ webRoot: webRoot() });
    for (const path of ["/api", "/api/x", "/api/_tansu/nothing"]) {
      const response = await app.request(path, { method: path === "/api/x" ? "POST" : "GET" });
      expect(response.status, path).toBe(503);
      expect(await response.json(), path).toEqual({ error: { code: "starting", message: "the server is starting" } });
    }
  });

  it("hands /api requests to the mounted API, keeping the server's headers", async () => {
    const { app, mountApi } = createServer({ webRoot: webRoot() });
    const seen: string[] = [];
    mountApi({
      fetch: (request) => {
        seen.push(`${request.method} ${new URL(request.url).pathname}`);
        return Response.json({ ok: true }, { status: 201 });
      },
    });
    const response = await app.request("/api/things", { method: "PUT" });
    expect(response.status).toBe(201);
    expect(seen).toEqual(["PUT /api/things"]);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
  });

  it("answers an error with JSON and no stack trace", async () => {
    const { app, mountApi } = createServer({ webRoot: webRoot() });
    mountApi({
      fetch: () => {
        throw new Error("secret detail at /srv/tansu/file.ts:12");
      },
    });
    const response = await app.request("/api/boom");
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ error: { code: "internal_error", message: "the server failed to answer" } });
    expect(body).not.toContain("secret detail");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("fails to start without a built shell, naming the missing file", () => {
    const empty = mkdtempSync(join(tmpdir(), "tansu-web-"));
    expect(() => createServer({ webRoot: empty })).toThrow(/index\.html/);
  });
});
