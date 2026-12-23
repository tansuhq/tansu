#!/usr/bin/env node
// Rule 12 (docs/architecture/rules-registry.md, ADR 0001): the core, the
// SDK's main entry, the contracts and every standard plugin run on Workers,
// so nothing they reach, dependencies included, imports a Node built-in.
// Bundles each entry for a neutral platform and lists every built-in import.
// Biome's noRestrictedImports catches the direct case in the editor; this
// catches the transitive one.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { rolldown } from "rolldown";

const BUILTINS = new Set(builtinModules.filter((name) => !name.startsWith("_")));

export const isBuiltin = (id) => id.startsWith("node:") || BUILTINS.has(id) || BUILTINS.has(id.split("/")[0]);

/**
 * Every built-in that bundling `inputs` reaches, with the file that imports
 * it, relative to `root`. Throws when an import does not resolve: the module
 * behind it would go unchecked.
 */
export async function builtinsReached(inputs, root) {
  const found = [];
  const unresolved = [];
  const bundle = await rolldown({
    input: inputs,
    platform: "neutral",
    onLog(level, log) {
      if (log.code === "UNRESOLVED_IMPORT") unresolved.push(log.message.split("\n")[0]);
      else if (level === "warn") console.warn(log.message);
    },
    resolve: {
      // Workspace packages export their sources under this condition (see vitest.config.ts).
      conditionNames: ["@tansuhq/source", "workerd", "worker", "import", "module", "default"],
      mainFields: ["module", "main"],
    },
    plugins: [
      {
        name: "tansu-portability",
        resolveId(id, importer) {
          if (!isBuiltin(id)) return null;
          found.push({ id, importer: importer ? relative(root, importer) : "(entry)" });
          return { id, external: true };
        },
      },
    ],
  });
  // rolldown() only sets up; modules are resolved when the output is generated.
  try {
    await bundle.generate({ format: "esm" });
  } finally {
    await bundle.close();
  }
  if (unresolved.length > 0) throw new Error(`portability: cannot check every module:\n${unresolved.join("\n")}`);
  return found;
}

/** The entry module of every portable workspace, in a fixed order. */
export function portableEntries(root) {
  const entries = [
    "packages/core/src/index.ts",
    "packages/sdk/src/index.ts", // not ./testing, which is Node only
    "packages/sdk/src/tabular/index.ts",
    "packages/contracts/src/index.ts",
    "packages/contracts/src/conformance/index.ts",
  ].map((path) => join(root, path));
  const plugins = join(root, "plugins");
  if (!existsSync(plugins)) return entries;
  for (const entry of readdirSync(plugins, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const pkg = join(plugins, entry.name, "package.json");
    if (!entry.isDirectory() || !existsSync(pkg)) continue;
    const exports = JSON.parse(readFileSync(pkg, "utf8")).exports;
    const source = exports?.["."]?.["@tansuhq/source"];
    entries.push(join(plugins, entry.name, typeof source === "string" ? source : "src/index.ts"));
  }
  return entries;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(import.meta.dirname, ".."));
  const entries = portableEntries(root);
  const found = await builtinsReached(entries, root);
  for (const { id, importer } of found)
    console.error(`${importer}: imports ${id}, a Node built-in, into a portable package (rule 12)`);
  if (found.length > 0) process.exitCode = 1;
  else console.log(`portability: ${entries.length} entries bundle for a neutral platform`);
}
