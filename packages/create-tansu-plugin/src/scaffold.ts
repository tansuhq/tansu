import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { PluginIdSchema } from "@tansuhq/sdk";

// `npm create tansu-plugin <dir>` (M2-21): copies template/ into a new
// directory, with the plugin's id and table prefix written in. The template
// is a plugin that works as it is, so what an author starts from is what CI
// validates and tests on every change.

/** The package's template/, whether this runs from src/ or from dist/src/. */
export function templateDir(from: string = fileURLToPath(import.meta.url)): string {
  let dir = dirname(from);
  while (!existsSync(join(dir, "template", "package.json"))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error("create-tansu-plugin: template/ is missing from the package");
    dir = parent;
  }
  return join(dir, "template");
}

/** Why `id` cannot name a plugin, or null when it can. */
export function idProblem(id: string): string | null {
  const parsed = PluginIdSchema.safeParse(id);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "not a plugin id");
}

/** npm drops a published .gitignore, so the template keeps it under another name. */
const RENAMED: Record<string, string> = { gitignore: ".gitignore" };

function files(dir: string, root = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "dist" ? [] : files(path, root);
    return [relative(root, path)];
  });
}

export type ScaffoldOptions = { id: string; version: string; template?: string };

/**
 * Writes a plugin named `id` into `target`, which must not exist or be empty,
 * and returns the paths written, relative to it. `version` is the Tansu
 * packages' version the plugin depends on.
 */
export function scaffold(target: string, { id, version, template = templateDir() }: ScaffoldOptions): string[] {
  const problem = idProblem(id);
  if (problem) throw new Error(problem);
  if (existsSync(target) && readdirSync(target).length > 0) throw new Error(`${target} is not empty`);
  const values: Record<string, string> = {
    __PLUGIN_ID__: id,
    __PLUGIN_PREFIX__: id.replaceAll("-", "_"),
    __TANSU_VERSION__: version,
  };
  const written: string[] = [];
  for (const file of files(template).sort()) {
    const name = RENAMED[file] ?? file;
    let text = readFileSync(join(template, file), "utf8");
    for (const [key, value] of Object.entries(values)) text = text.replaceAll(key, value);
    mkdirSync(dirname(join(target, name)), { recursive: true });
    writeFileSync(join(target, name), text);
    written.push(name);
  }
  return written;
}
