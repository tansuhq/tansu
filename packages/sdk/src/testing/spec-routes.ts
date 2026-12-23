import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Role } from "../host-api.ts";
import type { Harness } from "./harness.ts";

// A declarative page names its routes as strings, so a route that was
// renamed, or a form with another method than its handler, shows only when
// somebody opens the page. This asks each of them on the harness.

type Json = Record<string, unknown>;
type Call = { file: string; method: string; path: string; role: Role };

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What the shell adds to a block's request: its literal params, and a paged table's own. */
function requestPath(block: Json): string {
  const { path, params } = block.data as { path: string; params?: Json };
  const query = new URLSearchParams();
  // A param that names a filter is left out: the page may have it empty.
  for (const [name, value] of Object.entries(params ?? {})) if (!isObject(value)) query.set(name, String(value));
  if (block.paging === "cursor") {
    query.set("limit", "50");
    const { field, direction } = (block.sort ?? {}) as { field?: string; direction?: string };
    if (field) query.set("sort", field);
    if (direction) query.set("direction", direction);
  }
  return query.size > 0 ? `${path}?${query}` : path;
}

/**
 * Asks every route that the plugin's declarative pages and widgets name, and
 * returns a line for each that would not work: a `data` or `options` path
 * that does not answer 200 to the page's lowest role, and a form whose method
 * and path no route takes. A form is sent as an empty JSON object by an
 * admin, which a route should refuse; run it on a harness of its own.
 * `dir` is the package root. It does not read the shape of an answer.
 */
export async function checkSpecRoutes(harness: Harness, dir: string): Promise<string[]> {
  const calls = new Map<string, Call>();
  const add = (call: Call) => calls.set(`${call.role} ${call.method} ${call.path}`, call);

  const walk = async (value: unknown, file: string, role: Role): Promise<void> => {
    if (Array.isArray(value)) {
      for (const item of value) await walk(item, file, role);
      return;
    }
    if (!isObject(value)) return;
    if (isObject(value.data) && typeof value.data.path === "string")
      add({ file, method: "GET", path: requestPath(value), role });
    if (isObject(value.options) && typeof value.options.path === "string")
      add({ file, method: "GET", path: value.options.path, role });
    if (isObject(value.submit))
      add({ file, method: String(value.submit.method), path: String(value.submit.path), role: "admin" });
    for (const [key, item] of Object.entries(value))
      if ((key === "block" || key === "form") && typeof item === "string") await walkFile(item, role);
      else await walk(item, file, role);
  };
  const walkFile = async (file: string, role: Role) =>
    walk(JSON.parse(await readFile(join(dir, file), "utf8")), file, role);

  const { pages = [], widgets = [] } = harness.manifest.ui ?? {};
  for (const page of pages) if (page.spec) await walkFile(page.spec, page.role ?? "viewer");
  for (const widget of widgets) await walkFile(widget.spec, "viewer");

  const problems: string[] = [];
  for (const { file, method, path, role } of calls.values()) {
    const send = method !== "GET";
    const { status } = await harness.request(`/${path}`, {
      method,
      user: { id: 1, role },
      ...(send ? { headers: { "content-type": "application/json" }, body: "{}" } : {}),
    });
    if (send ? status === 404 || status >= 500 : status !== 200)
      problems.push(`${file}: ${method} ${path} answers ${status}${send ? "" : ` to a ${role}`}`);
  }
  return problems;
}
