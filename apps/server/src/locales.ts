import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import type { Env, Hono } from "hono";

// GET /api/_tansu/locales/:ns/:lang (M1-20): each ready plugin's strings,
// read once at boot from its manifest's `locales` directory. The shell's own
// namespace ships in its bundle. Public: the login page needs strings too,
// and locale files hold no data.

const LANGUAGE_FILE = /^([a-z]{2,3}(?:-[A-Z]{2})?)\.json$/;

export type LocaleSource = { id: string; dir: string; locales: string };

/** `<plugin id>/<lang>` → the parsed file. A bad file is skipped with a warning, never a failed boot. */
export function readLocales(
  sources: readonly LocaleSource[],
  log: (line: string) => void,
): Map<string, Record<string, unknown>> {
  const locales = new Map<string, Record<string, unknown>>();
  const warn = (plugin: string, file: string, reason: string) =>
    log(JSON.stringify({ level: "warn", message: "locale file skipped", plugin, file, reason }));
  for (const { id, dir, locales: relative } of sources) {
    let root: string;
    let names: string[];
    try {
      root = realpathSync(join(dir, relative));
      names = readdirSync(root);
    } catch {
      warn(id, relative, "the locales directory cannot be read");
      continue;
    }
    for (const name of names.sort()) {
      const language = LANGUAGE_FILE.exec(name)?.[1];
      if (!language) continue;
      try {
        const real = realpathSync(join(root, name));
        if (!real.startsWith(`${root}${sep}`)) throw new Error("it leaves the locales directory");
        const parsed: unknown = JSON.parse(readFileSync(real, "utf8"));
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
          throw new Error("it is not a JSON object");
        locales.set(`${id}/${language}`, parsed as Record<string, unknown>);
      } catch (error) {
        warn(id, name, error instanceof Error ? error.message : "unreadable");
      }
    }
  }
  return locales;
}

export function localeRoutes<E extends Env>(api: Hono<E>, locales: ReadonlyMap<string, Record<string, unknown>>): void {
  api.get("/_tansu/locales/:ns/:lang", (c) => {
    const strings = locales.get(`${c.req.param("ns")}/${c.req.param("lang")}`);
    if (!strings) return c.json({ error: { code: "not_found", message: "no such namespace or language" } }, 404);
    c.header("Cache-Control", "no-cache");
    return c.json(strings);
  });
}
