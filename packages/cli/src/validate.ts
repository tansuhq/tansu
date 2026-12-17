import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkConfigSchema, PluginManifestSchema, referencedPaths, SemverRangeSchema } from "@tansuhq/sdk";
import { isIconName } from "@tansuhq/ui";
import { resolveSpec } from "@tansuhq/ui/spec";

// `tansu plugin validate <dir>` (ADR 0003, rule 16): checks a plugin's
// package.json, its "tansu" manifest and every file the manifest names,
// without running any of its code.

export type Problem = { field: string; message: string };

const kindOf = (path: string): "file" | "dir" | null => {
  try {
    const info = statSync(path);
    return info.isFile() ? "file" : info.isDirectory() ? "dir" : null;
  } catch {
    return null;
  }
};

const fieldOf = (path: readonly PropertyKey[]) =>
  ["tansu", ...path]
    .map((part) => (typeof part === "number" ? `[${part}]` : `.${String(part)}`))
    .join("")
    .slice(1)
    .replace(/\.\[/g, "[");

/**
 * Checks the plugin package in `dir`. With `unbuilt`, a custom page's module
 * and the pages' stylesheet may be missing: a build writes it, and the repository's own check runs
 * before any build.
 */
export function validatePlugin(dir: string, { unbuilt = false }: { unbuilt?: boolean } = {}): Problem[] {
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "not valid JSON";
    return [{ field: "package.json", message: reason }];
  }
  if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg))
    return [{ field: "package.json", message: "not a JSON object" }];

  const problems: Problem[] = [];
  const keywords = pkg.keywords;
  if (!Array.isArray(keywords) || !keywords.includes("tansu-plugin"))
    problems.push({ field: "keywords", message: 'must include "tansu-plugin", so the catalog lists the package' });

  const engines = pkg.engines as Record<string, unknown> | undefined;
  const range = SemverRangeSchema.safeParse(engines?.tansu);
  if (!range.success)
    problems.push({ field: "engines.tansu", message: "a semver range of compatible Tansu versions, such as ^1.0.0" });

  if (pkg.tansu === undefined) {
    problems.push({ field: "tansu", message: 'missing: the "tansu" field holds the manifest' });
    return problems;
  }
  const parsed = PluginManifestSchema.safeParse(pkg.tansu);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) problems.push({ field: fieldOf(issue.path), message: issue.message });
    return problems;
  }
  const manifest = parsed.data;

  // `exports` may be a string, a subpath map ({ ".": … }) or a conditions
  // object ({ "import": … }), which stands for ".".
  const exports = pkg.exports as Record<string, unknown> | string | null | undefined;
  const entry =
    typeof exports === "string" || exports === null || exports === undefined
      ? (exports ?? undefined)
      : Object.keys(exports).some((key) => key.startsWith("."))
        ? exports["."]
        : exports;
  if (manifest.kind === "theme") {
    if (entry !== undefined)
      problems.push({ field: "exports", message: "a theme plugin has no code and no entry point" });
  } else if (entry === undefined) {
    problems.push({ field: 'exports["."]', message: "the entry module, whose default export is definePlugin(…)" });
  }

  for (const ref of referencedPaths(manifest)) {
    const found = kindOf(join(dir, ref.path));
    if (unbuilt && found === null && /^ui\.(pages\[\d+\]\.module|css)$/.test(ref.field)) continue;
    if (found !== ref.type)
      problems.push({
        field: `tansu.${ref.field}`,
        message: `${ref.path}: ${found ? `is a ${found}, expected a ${ref.type}` : "not found"}`,
      });
  }

  if (manifest.configSchema && kindOf(join(dir, manifest.configSchema)) === "file") {
    try {
      const schema = JSON.parse(readFileSync(join(dir, manifest.configSchema), "utf8"));
      for (const problem of checkConfigSchema(schema))
        problems.push({
          field: "tansu.configSchema",
          message: `${manifest.configSchema}: ${problem.path}: ${problem.message}`,
        });
    } catch {
      problems.push({ field: "tansu.configSchema", message: `${manifest.configSchema}: not valid JSON` });
    }
  }
  const readJson = (path: string): unknown => {
    if (kindOf(join(dir, path)) !== "file") throw new Error("not found");
    try {
      return JSON.parse(readFileSync(join(dir, path), "utf8"));
    } catch {
      throw new Error("not valid JSON");
    }
  };
  const checkSpec = (field: string, kind: "page" | "widget", file: string) => {
    // A missing file is already reported with the other referenced paths.
    if (kindOf(join(dir, file)) !== "file") return;
    const resolved = resolveSpec(kind, file, readJson);
    if (!resolved.ok) problems.push({ field, message: resolved.reason });
  };
  manifest.ui?.pages?.forEach((page, index) => {
    if (page.spec) checkSpec(`tansu.ui.pages[${index}].spec`, "page", page.spec);
  });
  manifest.ui?.widgets?.forEach((widget, index) => {
    checkSpec(`tansu.ui.widgets[${index}].spec`, "widget", widget.spec);
  });
  manifest.ui?.nav?.forEach((entry, index) => {
    if (!isIconName(entry.icon))
      problems.push({
        field: `tansu.ui.nav[${index}].icon`,
        message: `${entry.icon}: not in @tansuhq/ui's icon set`,
      });
  });
  if (
    manifest.locales &&
    kindOf(join(dir, manifest.locales)) === "dir" &&
    kindOf(join(dir, manifest.locales, "en.json")) !== "file"
  )
    problems.push({
      field: "tansu.locales",
      message: `${manifest.locales}/en.json: not found; every plugin ships English`,
    });

  return problems;
}
