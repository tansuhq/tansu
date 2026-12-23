import { PluginIdSchema, runTransaction } from "@tansuhq/sdk";
import { sql } from "drizzle-orm";
import type { Hono } from "hono";
import { type ApiEnv, requireRole } from "../auth/http.ts";
import type { Database } from "../database.ts";
import { errorBody } from "../http-errors.ts";

// What an uninstalled plugin leaves behind (ADR 0006, M2-08): its tables,
// its migration records and its settings stay until an admin purges them.
// Purge takes a backup first, then drops all of it in one transaction.

/** A plugin's table prefix: its id with `-` as `_`, then `_` (docs/plugin-api.md, Tables). */
export const tablePrefix = (pluginId: string) => `${pluginId.replaceAll("-", "_")}_`;

export type LeftoverTable = { name: string; rows: number; bytes: number | null };

export type Leftover = {
  pluginId: string;
  /** The npm package the last boot that saw it recorded, or null. */
  package: string | null;
  tables: LeftoverTable[];
  /** Whether it left settings. */
  settings: boolean;
};

type Row = Record<string, unknown>;

/**
 * Every plugin id the database knows: recorded plugins, migration owners and
 * settings owners. The core's own owners (`_tansu`, `tansu`) and a user's
 * (`user:<id>`) are not valid plugin ids, so they are left out.
 */
async function knownIds(db: Database): Promise<Map<string, string | null>> {
  const ids = new Map<string, string | null>();
  const add = (id: unknown, pkg: unknown = null) => {
    if (typeof id !== "string" || !PluginIdSchema.safeParse(id).success) return;
    if (!ids.has(id) || (ids.get(id) === null && typeof pkg === "string"))
      ids.set(id, typeof pkg === "string" ? pkg : null);
  };
  for (const row of await db.all<Row>(sql`SELECT plugin_id, package_name FROM _tansu_plugins`))
    add(row.plugin_id, row.package_name);
  for (const row of await db.all<Row>(sql`SELECT DISTINCT plugin_id FROM _tansu_migrations`)) add(row.plugin_id);
  for (const row of await db.all<Row>(sql`SELECT DISTINCT owner FROM _tansu_settings`)) add(row.owner);
  return ids;
}

/**
 * The tables carrying `pluginId`'s prefix, minus those that carry the longer
 * prefix of another known plugin (`yahoo_` must not take `yahoo_prices_…`).
 */
async function tablesOf(db: Database, pluginId: string, known: Iterable<string>): Promise<string[]> {
  const prefix = tablePrefix(pluginId);
  const longer = [...known].map(tablePrefix).filter((other) => other !== prefix && other.startsWith(prefix));
  const rows = await db.all<Row>(sql`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`);
  return rows
    .map((row) => String(row.name))
    .filter(
      (name) => name.startsWith(prefix) && !name.startsWith("_") && !longer.some((other) => name.startsWith(other)),
    );
}

/**
 * `tables` with each one before those it refers to: SQLite empties a table
 * before dropping it, and a row still referred to with ON DELETE RESTRICT
 * stops that. Tables that refer to each other keep the order they came in.
 */
async function referrersFirst(db: Database, tables: readonly string[]): Promise<string[]> {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const visit = async (name: string) => {
    if (seen.has(name) || !tables.includes(name)) return;
    seen.add(name);
    for (const row of await db.all<Row>(sql`SELECT DISTINCT "table" AS parent FROM pragma_foreign_key_list(${name})`))
      await visit(String(row.parent));
    ordered.unshift(name);
  };
  for (const name of tables) await visit(name);
  return ordered;
}

/** Table sizes from `dbstat` where the SQLite build has it; null elsewhere. */
async function sizes(db: Database): Promise<Map<string, number> | null> {
  try {
    const rows = await db.all<Row>(sql`SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name`);
    return new Map(rows.map((row) => [String(row.name), Number(row.bytes)]));
  } catch {
    return null;
  }
}

/** The plugins the database knows that are not among `loaded` (ids of plugins this process found), with what they left. */
export async function listLeftovers(db: Database, loaded: ReadonlySet<string>): Promise<Leftover[]> {
  const known = await knownIds(db);
  const bytes = await sizes(db);
  const settingsOwners = new Set(
    (await db.all<Row>(sql`SELECT DISTINCT owner FROM _tansu_settings`)).map((row) => String(row.owner)),
  );
  const leftovers: Leftover[] = [];
  for (const [pluginId, pkg] of [...known].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (loaded.has(pluginId)) continue;
    const tables: LeftoverTable[] = [];
    for (const name of await tablesOf(db, pluginId, known.keys())) {
      const [count] = await db.all<Row>(sql`SELECT COUNT(*) AS n FROM ${sql.identifier(name)}`);
      tables.push({ name, rows: Number(count?.n ?? 0), bytes: bytes?.get(name) ?? null });
    }
    leftovers.push({ pluginId, package: pkg, tables, settings: settingsOwners.has(pluginId) });
  }
  return leftovers;
}

export type PurgeOutcome =
  | { ok: true; pluginId: string; tables: string[] }
  | { ok: false; status: 404 | 409 | 500; code: string; message: string };

/**
 * Drops an uninstalled plugin's tables, migration records, settings and
 * plugin record in one transaction, after `backup` succeeds. Refuses a
 * plugin this process loaded, ready or disabled: uninstall it first.
 */
export async function purgePlugin(
  db: Database,
  pluginId: string,
  options: { loaded: ReadonlySet<string>; backup: () => Promise<unknown> },
): Promise<PurgeOutcome> {
  if (options.loaded.has(pluginId))
    return { ok: false, status: 409, code: "installed", message: `${pluginId} is installed: uninstall it first` };
  const known = await knownIds(db);
  if (!known.has(pluginId))
    return { ok: false, status: 404, code: "not_found", message: `nothing is left of a plugin ${pluginId}` };
  try {
    await options.backup();
  } catch {
    return {
      ok: false,
      status: 500,
      code: "backup_failed",
      message: "the database backup failed, so nothing was purged",
    };
  }
  const tables = await referrersFirst(db, await tablesOf(db, pluginId, known.keys()));
  await runTransaction(db, async (tx) => {
    // Tables that refer to each other: the check waits for the commit, when both are gone.
    await tx.run(sql`PRAGMA defer_foreign_keys = ON`);
    for (const name of tables) await tx.run(sql`DROP TABLE ${sql.identifier(name)}`);
    await tx.run(sql`DELETE FROM _tansu_migrations WHERE plugin_id = ${pluginId}`);
    await tx.run(sql`DELETE FROM _tansu_settings WHERE owner = ${pluginId}`);
    await tx.run(sql`DELETE FROM _tansu_plugins WHERE plugin_id = ${pluginId}`);
  });
  return { ok: true, pluginId, tables };
}

/**
 * GET /_tansu/plugins/leftovers and POST /_tansu/plugins/purge `{ pluginId }`,
 * admin only. `loaded` is the ids of the plugins this process found.
 */
export function leftoverRoutes(
  api: Hono<ApiEnv>,
  options: { db: Database; loaded: () => ReadonlySet<string>; backup: () => Promise<unknown> },
): void {
  api.get("/_tansu/plugins/leftovers", requireRole("admin"), async (c) =>
    c.json({ leftovers: await listLeftovers(options.db, options.loaded()) }),
  );
  api.post("/_tansu/plugins/purge", requireRole("admin"), async (c) => {
    const body = (await c.req.json().catch(() => null)) as { pluginId?: unknown } | null;
    const pluginId = body?.pluginId;
    if (!PluginIdSchema.safeParse(pluginId).success)
      return c.json(errorBody("validation", "name the plugin id to purge"), 422);
    const outcome = await purgePlugin(options.db, pluginId as string, {
      loaded: options.loaded(),
      backup: options.backup,
    });
    if (!outcome.ok) return c.json(errorBody(outcome.code, outcome.message), outcome.status);
    return c.json({ pluginId: outcome.pluginId, tables: outcome.tables });
  });
}
