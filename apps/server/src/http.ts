import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { errorBody } from "@tansuhq/core";
import { type Context, Hono } from "hono";
import type { AssetResolver } from "./plugin-assets.ts";

// The HTTP surface of M1-07: health, readiness, the built shell and the
// headers of docs/security-model.md ("The browser").

const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "bluetooth=()",
  "browsing-topics=()",
  "camera=()",
  "display-capture=()",
  "geolocation=()",
  "gyroscope=()",
  "hid=()",
  "magnetometer=()",
  "microphone=()",
  "midi=()",
  "payment=()",
  "serial=()",
  "usb=()",
].join(", ");

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

// Paths answered by the server itself, never by the shell.
const isServerPath = (path: string) =>
  path === "/api" || path.startsWith("/api/") || path === "/mcp" || path === "/health" || path === "/ready";

/** CSP source expressions for every inline `<script>` in the shell's HTML. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\ssrc\s*=/i.test(` ${match[1]}`)) continue;
    hashes.push(
      `'sha256-${createHash("sha256")
        .update(match[2] ?? "")
        .digest("base64")}'`,
    );
  }
  return hashes;
}

function contentSecurityPolicy(html: string): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...inlineScriptHashes(html)].join(" "),
    // Inline style attributes: Radix and the chart renderer position
    // elements with them (security model; style-src-attr is Phase 1 work).
    "style-src 'self' 'unsafe-inline'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "connect-src 'self'",
  ].join("; ");
}

/** What serves `/api/*` or `/mcp` once the database is open: an app of the core. */
export type ApiHandler = { fetch: (request: Request, env?: unknown) => Response | Promise<Response> };

export type Server = {
  app: Hono;
  markReady: () => void;
  mountApi: (api: ApiHandler) => void;
  mountMcp: (mcp: ApiHandler) => void;
  /** Hands /plugins/<id>/<version>/… to the plugins' assets once boot knows where they are. */
  mountPluginAssets: (assets: AssetResolver) => void;
};

/** Builds the app over a built shell in `webRoot` (the `apps/web` build). */
export function createServer({ webRoot }: { webRoot: string }): Server {
  const root = resolve(webRoot);
  const indexPath = join(root, "index.html");
  if (!existsSync(indexPath)) throw new Error(`server: no built shell at ${indexPath}; run npm run build first`);
  const index = readFileSync(indexPath, "utf8");
  const csp = contentSecurityPolicy(index);
  let ready = false;
  let api: ApiHandler | null = null;
  let mcp: ApiHandler | null = null;
  let assets: AssetResolver | null = null;

  const app = new Hono();

  app.use(async (c, next) => {
    await next();
    c.header("Content-Security-Policy", csp);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    c.header("Permissions-Policy", PERMISSIONS_POLICY);
    if (isServerPath(c.req.path) || c.res.headers.get("content-type")?.startsWith("application/json"))
      c.header("Cache-Control", "no-store");
  });

  app.get("/health", (c) => c.json({ status: "ok" }));
  app.get("/ready", (c) => (ready ? c.json({ status: "ready" }) : c.json({ status: "starting" }, 503)));

  const sendFile = async (c: Context, file: string, cacheControl: string) => {
    c.header("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
    c.header("Cache-Control", cacheControl);
    if (c.req.method === "HEAD") return c.body(null);
    return c.body(new Uint8Array(await readFile(file)));
  };

  // Custom pages' bundles (ADR 0023). A plugin's files can change without its
  // version changing while it is developed, so the browser revalidates.
  app.on(["GET", "HEAD"], "/plugins/*", async (c, next) => {
    const file = assets ? await assets(c.req.path) : null;
    return file ? sendFile(c, file, "no-cache") : next();
  });

  // Static files from the build, then the shell for client-side routes.
  app.on(["GET", "HEAD"], "*", async (c, next) => {
    const path = c.req.path;
    if (isServerPath(path) || path.startsWith("/plugins/")) return next();
    const file = resolve(root, `.${path}`);
    if (file !== root && !file.startsWith(`${root}${sep}`)) return next();
    const info = await stat(file).catch(() => null);
    if (info?.isFile())
      return sendFile(c, file, path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
    // A path that names a file (it has an extension) and was not found is a
    // 404, not the shell: a missing script must not come back as HTML.
    if (extname(path)) return next();
    c.header("Cache-Control", "no-cache");
    return c.html(c.req.method === "HEAD" ? "" : index);
  });

  // Hono cannot add routes once it has served a request, and the API needs
  // the database, which opens after /health answers: the route is here from
  // the start and hands over to the API app once boot mounts it.
  const starting = (c: Context) => c.json(errorBody("starting", "the server is starting"), 503);
  app.all("/api/*", (c) => api?.fetch(c.req.raw, c.env) ?? starting(c));
  app.all("/mcp", (c) => mcp?.fetch(c.req.raw, c.env) ?? starting(c));

  app.notFound((c) => c.json(errorBody("not_found", "no such file or endpoint"), 404));
  app.onError((_error, c) => c.json(errorBody("internal_error", "the server failed to answer"), 500));

  return {
    app,
    markReady: () => {
      ready = true;
    },
    mountApi: (handler) => {
      api = handler;
    },
    mountMcp: (handler) => {
      mcp = handler;
    },
    mountPluginAssets: (resolver) => {
      assets = resolver;
    },
  };
}
