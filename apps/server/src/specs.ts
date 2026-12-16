import { readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import type { PluginManifest } from "@tansuhq/sdk";
import { type ResolvedSpec, resolveSpec } from "@tansuhq/ui/spec";

// Boot-time validation of declarative specs (docs/ui/declarative-spec.md,
// Strict validation): each ready plugin's page and widget spec files are
// read once, with a page's block files read in. An invalid one disables that
// page or widget, with the reason logged and shown to admins; the plugin
// keeps running.

export type SpecSource = { id: string; dir: string; manifest: PluginManifest };

/** `<plugin>/page/<id>` or `<plugin>/widget/<id>` → the resolved spec or the reason it is disabled. */
export type Specs = ReadonlyMap<string, ResolvedSpec>;

export const specKey = (plugin: string, kind: "page" | "widget", id: string) => `${plugin}/${kind}/${id}`;

/** A reader for JSON files inside `dir` only: a link that leaves the package is refused. */
export function packageReader(dir: string): (path: string) => unknown {
  const root = realpathSync(dir);
  return (path) => {
    let real: string;
    try {
      real = realpathSync(join(root, path));
    } catch {
      throw new Error("not found");
    }
    if (!real.startsWith(`${root}${sep}`)) throw new Error("it leaves the plugin's package");
    try {
      return JSON.parse(readFileSync(real, "utf8"));
    } catch {
      throw new Error("not valid JSON");
    }
  };
}

export function readSpecs(sources: readonly SpecSource[], log: (line: string) => void): Map<string, ResolvedSpec> {
  const specs = new Map<string, ResolvedSpec>();
  for (const { id, dir, manifest } of sources) {
    if (!manifest.ui) continue;
    const read = packageReader(dir);
    const record = (kind: "page" | "widget", item: string, resolved: ResolvedSpec) => {
      specs.set(specKey(id, kind, item), resolved);
      if (!resolved.ok)
        log(
          JSON.stringify({
            level: "warn",
            message: `${kind} disabled`,
            plugin: id,
            [kind]: item,
            reason: resolved.reason,
          }),
        );
    };
    for (const page of manifest.ui?.pages ?? [])
      if (page.spec) record("page", page.id, resolveSpec("page", page.spec, read));
    for (const widget of manifest.ui?.widgets ?? [])
      record("widget", widget.id, resolveSpec("widget", widget.spec, read));
  }
  return specs;
}
