import { realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";

// Plugin assets (ADR 0023): a custom page's bundle and anything it loads,
// served same-origin at /plugins/<id>/<version>/<path> from the ready
// plugin's package directory. Only the running version answers, and a path
// that leaves the package, through `..` or a link, is a 404 like any other
// missing file.

export type AssetSource = { id: string; version: string; dir: string };

/** Turns a request path into a file inside the named plugin's package, or null. */
export type AssetResolver = (pathname: string) => Promise<string | null>;

const PREFIX = "/plugins/";

const decode = (part: string): string | null => {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
};

export function pluginAssets(sources: readonly AssetSource[]): AssetResolver {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const roots = new Map<string, Promise<string | null>>();
  const rootOf = (dir: string) => {
    let root = roots.get(dir);
    if (!root) {
      root = realpath(dir).catch(() => null);
      roots.set(dir, root);
    }
    return root;
  };
  return async (pathname) => {
    if (!pathname.startsWith(PREFIX)) return null;
    const parts = pathname.slice(PREFIX.length).split("/").map(decode);
    const [id, version, ...rest] = parts;
    const source = id ? byId.get(id) : undefined;
    if (!source || version !== source.version || rest.length === 0) return null;
    // Each segment, once decoded, must still be one plain name.
    if (rest.some((part) => !part || part === "." || part === ".." || /[/\\\0]/.test(part))) return null;
    const root = await rootOf(source.dir);
    if (!root) return null;
    const file = await realpath(join(root, ...(rest as string[]))).catch(() => null);
    if (!file?.startsWith(`${root}${sep}`)) return null;
    const info = await stat(file).catch(() => null);
    return info?.isFile() ? file : null;
  };
}
