import type { Hono } from "hono";
import { type ApiEnv, requireRole } from "../auth/http.ts";
import { errorBody } from "../http-errors.ts";
import { isRegistryName } from "./install.ts";

// The plugin catalog (M2-06, ADR 0002): the registry's packages with the
// keyword `tansu-plugin`, marked when this repository's verified.json lists
// them. Answers are cached; a failed refresh falls back to the last list.

/** The keyword a package carries to be listed. */
export const PLUGIN_KEYWORD = "tansu-plugin";

export type CatalogEntry = {
  name: string;
  description: string | null;
  /** The registry's latest version. */
  version: string;
  /** Listed in verified.json. */
  verified: boolean;
};

export type CatalogList = {
  plugins: CatalogEntry[];
  /** When the registry gave this list, ISO 8601. */
  fetchedAt: string;
  /** True when the registry failed and this is the last list it gave. */
  stale: boolean;
};

export type PluginCatalog = {
  /** The list, or null when the registry fails and nothing is cached. */
  list(): Promise<CatalogList | null>;
};

export type CatalogOptions = {
  /** TANSU_NPM_REGISTRY, ending in a slash. */
  registry: string;
  /** Package names from verified.json. */
  verified: ReadonlySet<string>;
  fetch?: typeof fetch;
  now?: () => Date;
  log?: (line: string) => void;
  /** How long a list is served without asking the registry again. */
  ttlMs?: number;
  timeoutMs?: number;
  /** The most packages read, over pages of `PAGE_SIZE`. */
  maxEntries?: number;
};

export const CATALOG_TTL_MS = 15 * 60 * 1000;
const PAGE_SIZE = 250;
const DESCRIPTION_MAX = 300;

/**
 * One search page's address: npm's `/-/v1/search`. npm reads the
 * `keywords:` qualifier; Verdaccio ignores it and finds nothing, so a
 * search that comes back empty runs again with the plain word (`plain`).
 */
export function searchUrl(registry: string, from: number, size = PAGE_SIZE, plain = false): string {
  return `${registry}-/v1/search?text=${plain ? "" : "keywords:"}${PLUGIN_KEYWORD}&size=${size}&from=${from}`;
}

/** A search result's package as an entry, or null when it is not a plugin package. */
export function catalogEntry(value: unknown, verified: ReadonlySet<string>): CatalogEntry | null {
  const pkg = (value as { package?: unknown } | null)?.package as Record<string, unknown> | undefined;
  if (typeof pkg !== "object" || pkg === null) return null;
  const { name, description, keywords } = pkg;
  // npm gives `version`; Verdaccio gives only `dist-tags`.
  const version = pkg.version ?? (pkg["dist-tags"] as { latest?: unknown } | undefined)?.latest;
  if (typeof name !== "string" || !isRegistryName(name)) return null;
  if (typeof version !== "string" || version.length === 0 || version.length > 64) return null;
  // The search matches loosely on some registries; the keyword itself decides.
  if (!Array.isArray(keywords) || !keywords.includes(PLUGIN_KEYWORD)) return null;
  return {
    name,
    version,
    description: typeof description === "string" && description ? description.slice(0, DESCRIPTION_MAX) : null,
    verified: verified.has(name),
  };
}

const byVerifiedThenName = (a: CatalogEntry, b: CatalogEntry) =>
  Number(b.verified) - Number(a.verified) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export function createPluginCatalog(options: CatalogOptions): PluginCatalog {
  const { registry, verified } = options;
  const fetchJson = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => console.error(line));
  const ttlMs = options.ttlMs ?? CATALOG_TTL_MS;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxEntries = options.maxEntries ?? 1000;
  let cached: { plugins: CatalogEntry[]; at: Date } | null = null;
  let pending: Promise<CatalogList | null> | null = null;

  async function search(plain = false): Promise<CatalogEntry[]> {
    const found = new Map<string, CatalogEntry>();
    let seen = 0;
    for (let from = 0; from < maxEntries; from += PAGE_SIZE) {
      const response = await fetchJson(searchUrl(registry, from, Math.min(PAGE_SIZE, maxEntries - from), plain), {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`registry search answered ${response.status}`);
      const body = (await response.json()) as { objects?: unknown };
      if (!Array.isArray(body.objects)) throw new Error("registry search gave no objects");
      seen += body.objects.length;
      for (const object of body.objects) {
        const entry = catalogEntry(object, verified);
        if (entry && !found.has(entry.name)) found.set(entry.name, entry);
      }
      if (body.objects.length < PAGE_SIZE) break;
    }
    if (seen === 0 && !plain) return search(true);
    return [...found.values()].sort(byVerifiedThenName);
  }

  async function refresh(): Promise<CatalogList | null> {
    try {
      const plugins = await search();
      cached = { plugins, at: now() };
      return { plugins, fetchedAt: cached.at.toISOString(), stale: false };
    } catch (error) {
      log(
        JSON.stringify({
          level: "warn",
          message: "plugin catalog refresh failed",
          error: error instanceof Error ? error.name : "unknown",
          stale: cached !== null,
        }),
      );
      return cached && { plugins: cached.plugins, fetchedAt: cached.at.toISOString(), stale: true };
    }
  }

  return {
    list() {
      if (cached && now().getTime() - cached.at.getTime() < ttlMs)
        return Promise.resolve({ plugins: cached.plugins, fetchedAt: cached.at.toISOString(), stale: false });
      // Concurrent callers share one refresh.
      pending ??= refresh().finally(() => {
        pending = null;
      });
      return pending;
    },
  };
}

/**
 * GET /_tansu/plugins/catalog, admin only: the catalog, each entry with the
 * version this instance runs, or null. 502 when the registry fails and no
 * list is cached.
 */
export function catalogRoutes(
  api: Hono<ApiEnv>,
  catalog: PluginCatalog,
  installed: () => ReadonlyMap<string, string>,
): void {
  api.get("/_tansu/plugins/catalog", requireRole("admin"), async (c) => {
    const list = await catalog.list();
    if (!list) return c.json(errorBody("registry_unreachable", "the plugin registry cannot be reached"), 502);
    const versions = installed();
    return c.json({
      ...list,
      plugins: list.plugins.map((entry) => ({ ...entry, installed: versions.get(entry.name) ?? null })),
    });
  });
}
