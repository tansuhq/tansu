import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { DiscoveredPlugin } from "@tansuhq/core";
import { readMigrations } from "./migration-files.ts";

// Boot step 3 on Node: find plugin packages and read their package.json,
// without importing anything (docs/architecture/overview.md, Boot).

function readPackage(dir: string): { pkg: Record<string, unknown>; error: string | null } {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return { pkg: {}, error: "not a JSON object" };
    return { pkg: parsed as Record<string, unknown>, error: null };
  } catch (error) {
    return { pkg: {}, error: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "not valid JSON" };
  }
}

/** A path inside `root`, or an error: a manifest must not reach outside its package. */
function inside(root: string, path: string): string {
  const full = resolve(root, path);
  const real = existsSync(full) ? realpathSync(full) : full;
  const base = realpathSync(root);
  if (real !== base && !real.startsWith(`${base}${sep}`)) throw new Error(`${path} leaves the package`);
  return real;
}

/** The file `exports["."]` names: a string, a subpath map or a conditions object, preferring import, then default. */
function entryOf(pkg: Record<string, unknown>): string | null {
  const pick = (target: unknown): string | null => {
    if (typeof target === "string") return target;
    if (typeof target !== "object" || target === null) return null;
    const conditions = target as Record<string, unknown>;
    return pick(conditions.import) ?? pick(conditions.default) ?? null;
  };
  const exports = pkg.exports;
  if (typeof exports === "object" && exports !== null && Object.keys(exports).some((key) => key.startsWith(".")))
    return pick((exports as Record<string, unknown>)["."]);
  return pick(exports);
}

function discovered(dir: string, source: DiscoveredPlugin["source"]): DiscoveredPlugin {
  const { pkg: packageJson, error: packageError } = readPackage(dir);
  return {
    source,
    location: dir,
    packageJson,
    packageError,
    readMigrations: (migrations) => readMigrations(inside(dir, migrations)),
    importEntry: async () => {
      if (packageError) throw new Error(`package.json: ${packageError}`);
      const entry = entryOf(packageJson);
      if (!entry) throw new Error('package.json has no exports["."] entry');
      return (await import(pathToFileURL(inside(dir, entry)).href)) as Record<string, unknown>;
    },
  };
}

/**
 * The standard plugins (each subdirectory of `standardDir`, in name order),
 * then the packages installed under `installedDir`: the dependencies of its
 * package.json, found in its node_modules.
 */
export function discoverPlugins({
  standardDir,
  installedDir,
}: {
  standardDir?: string | undefined;
  installedDir: string;
}): DiscoveredPlugin[] {
  const found: DiscoveredPlugin[] = [];
  if (standardDir && existsSync(standardDir)) {
    for (const entry of readdirSync(standardDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)))
      if (entry.isDirectory()) found.push(discovered(join(standardDir, entry.name), "standard"));
  }
  const root = readPackage(installedDir);
  if (root.error === null) {
    const dependencies = root.pkg.dependencies;
    const names = typeof dependencies === "object" && dependencies !== null ? Object.keys(dependencies).sort() : [];
    for (const name of names)
      found.push(discovered(join(installedDir, "node_modules", ...name.split("/")), "installed"));
  }
  return found;
}
