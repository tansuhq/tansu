// The shell's service worker decides here, without touching the network or a
// cache, what answers each request (docs/ui/declarative-spec.md, "Installing
// the shell"). The worker in worker.ts only carries the decision out.

/** The precached shell: the build's index.html, kept under the root path. */
export const SHELL_PATH = "/";

/** What the build bakes into sw.js: a version that changes with any file's content, and the files. */
export type ShellManifest = { version: string; files: readonly string[] };

export type Route =
  /** Not the worker's business: the browser goes to the network as if no worker were there. */
  | { kind: "network" }
  /** A file of this shell version, answered from the precache. */
  | { kind: "precached"; path: string }
  /** A hashed build file that is not precached: cached the first time it is fetched. */
  | { kind: "immutable" }
  /** A plugin's asset: the version in its path names it, so it is cached by URL. */
  | { kind: "plugin"; id: string; version: string };

export type RequestLike = { method: string; url: string; mode: string };

const SHELL_PREFIX = "tansu-shell-";
export const ASSETS_CACHE = "tansu-assets";
export const PLUGINS_CACHE = "tansu-plugins";
export const shellCache = (version: string) => `${SHELL_PREFIX}${version}`;

// The same split as the server's isServerPath: /api carries user data and
// sessions, and the probes must reach the process. None of it is cached.
const isServerPath = (path: string) =>
  path === "/api" || path.startsWith("/api/") || path === "/mcp" || path === "/health" || path === "/ready";

const hasExtension = (path: string) => /\.[^/]*$/.test(path);
const PLUGIN_ASSET = /^\/plugins\/([^/]+)\/([^/]+)\/.+/;

export function routeRequest(request: RequestLike, origin: string, precached: ReadonlySet<string>): Route {
  if (request.method !== "GET") return { kind: "network" };
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { kind: "network" };
  }
  if (url.origin !== origin) return { kind: "network" };
  const path = url.pathname;
  if (isServerPath(path)) return { kind: "network" };
  if (precached.has(path)) return { kind: "precached", path };
  // The server answers a path without an extension with the shell, and a
  // missing file with a 404; the worker keeps that split.
  if (request.mode === "navigate")
    return hasExtension(path) ? { kind: "network" } : { kind: "precached", path: SHELL_PATH };
  if (path.startsWith("/assets/")) return { kind: "immutable" };
  const plugin = PLUGIN_ASSET.exec(path);
  if (plugin?.[1] && plugin[2]) return { kind: "plugin", id: plugin[1], version: plugin[2] };
  return { kind: "network" };
}

/** Cached plugin files of `id` at any version but `version`: an update or a rollback leaves them unused. */
export function otherPluginVersions(cachedUrls: readonly string[], id: string, version: string): string[] {
  return cachedUrls.filter((cached) => {
    let path: string;
    try {
      path = new URL(cached).pathname;
    } catch {
      return false;
    }
    const match = PLUGIN_ASSET.exec(path);
    return match?.[1] === id && match[2] !== version;
  });
}

/**
 * Caches to delete once `version` is active: older shells, and the runtime
 * asset cache, whose hashed files belong to an older build. Plugin assets
 * stay: their version is the plugin's, not the shell's.
 */
export function staleCaches(names: readonly string[], version: string): string[] {
  return names.filter(
    (name) => (name.startsWith(SHELL_PREFIX) && name !== shellCache(version)) || name === ASSETS_CACHE,
  );
}

// Fonts come in Fontsource's subsets: the latin one is precached, the others
// load when a page needs them (docs/theming.md, "Fonts").
const FONT = /\.(?:woff2?|ttf|otf)$/;
const LATIN = /(?:^|[-_/.])latin(?:[-_.]|$)/;

/** Whether a built file, by its name relative to the build directory, belongs in the precache. */
export function isPrecached(file: string): boolean {
  if (file.endsWith(".map") || file === "sw.js") return false;
  if (FONT.test(file)) return LATIN.test(file.replace(/latin-ext/g, ""));
  return true;
}

/** The precache's paths for a build, from its file names relative to the build directory. */
export function precacheList(files: readonly string[]): string[] {
  if (!files.includes("index.html")) throw new Error("pwa: the build has no index.html to precache");
  const paths = files
    .filter((file) => file !== "index.html" && isPrecached(file))
    .map((file) => `/${file}`)
    .sort();
  return [SHELL_PATH, ...paths];
}
