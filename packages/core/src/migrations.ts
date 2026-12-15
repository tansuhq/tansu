import { sql } from "drizzle-orm";
import type { DatabaseAdapter } from "./database.ts";

// Hand-written, append-only SQL migrations per owner: the core or a plugin
// (ADR 0006; docs/plugin-api.md, Storage). Rule 13: a migration applied
// once never changes, so the runner refuses to start when one did.

export type Migration = { id: string; sql: string };
export type MigrationSet = { owner: string; migrations: readonly Migration[] };
export type MigrationReport = {
  applied: { owner: string; id: string }[];
  /** The snapshot taken before applying anything; null when nothing was pending. */
  backup: string | null;
};

export class MigrationError extends Error {
  constructor(
    readonly owner: string,
    readonly migrationId: string | null,
    detail: string,
    options?: { cause?: unknown },
  ) {
    const where = owner ? `${owner}${migrationId ? `/${migrationId}` : ""}: ` : "";
    super(`migrations: ${where}${detail}`, options);
    this.name = "MigrationError";
  }
}

const ID = /^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*$/;

/** SHA-256 of the text's UTF-8 bytes, in hex: the same as `sha256sum` of the file. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Ids are `NNNN_description`, numbered from 0001 without gaps, in order. */
export function checkSequence({ owner, migrations }: MigrationSet): void {
  if (!owner) throw new MigrationError("", null, "an owner id is required");
  migrations.forEach(({ id }, index) => {
    const match = ID.exec(id);
    if (!match) throw new MigrationError(owner, id, "the id must be NNNN_description, in lower case");
    const expected = String(index + 1).padStart(4, "0");
    if (match[1] !== expected)
      throw new MigrationError(owner, id, `expected number ${expected}; numbers run from 0001 without gaps`);
  });
}

const BOOTSTRAP = `CREATE TABLE IF NOT EXISTS _tansu_migrations (
  plugin_id TEXT NOT NULL,
  migration_id TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (plugin_id, migration_id)
) STRICT;`;

/**
 * Checks every set against what `_tansu_migrations` records, then applies
 * the pending migrations owner by owner, in the order given, each in its own
 * transaction, after one backup into `backupDir`. Stops at the first
 * migration that fails; the ones before it stay applied.
 */
export async function runMigrations(
  adapter: DatabaseAdapter,
  sets: readonly MigrationSet[],
  options: { backupDir: string },
): Promise<MigrationReport> {
  const owners = new Set<string>();
  for (const set of sets) {
    checkSequence(set);
    if (owners.has(set.owner)) throw new MigrationError(set.owner, null, "listed twice");
    owners.add(set.owner);
  }

  await adapter.exec(BOOTSTRAP);
  const rows = await adapter.db.all<{ plugin_id: string; migration_id: string; checksum: string }>(
    sql`SELECT plugin_id, migration_id, checksum FROM _tansu_migrations`,
  );
  const applied = new Map(rows.map((row) => [`${row.plugin_id}\u0000${row.migration_id}`, row.checksum]));

  const pending: { owner: string; migration: Migration; checksum: string }[] = [];
  for (const { owner, migrations } of sets) {
    const ids = new Set(migrations.map((migration) => migration.id));
    for (const row of rows) {
      if (row.plugin_id === owner && !ids.has(row.migration_id))
        throw new MigrationError(owner, row.migration_id, "applied but missing from the package");
    }
    for (const migration of migrations) {
      const checksum = await sha256Hex(migration.sql);
      const recorded = applied.get(`${owner}\u0000${migration.id}`);
      if (recorded === undefined) pending.push({ owner, migration, checksum });
      else if (recorded !== checksum)
        throw new MigrationError(
          owner,
          migration.id,
          "changed after it was applied; a shipped migration never changes (rule 13)",
        );
    }
  }
  if (!pending.length) return { applied: [], backup: null };

  const backup = await adapter.backup(options.backupDir);
  const report: MigrationReport = { applied: [], backup };
  for (const { owner, migration, checksum } of pending) {
    await adapter.exec("BEGIN IMMEDIATE");
    try {
      await adapter.exec(migration.sql);
      await adapter.db.run(
        sql`INSERT INTO _tansu_migrations (plugin_id, migration_id, checksum, applied_at)
            VALUES (${owner}, ${migration.id}, ${checksum}, ${new Date().toISOString()})`,
      );
      await adapter.exec("COMMIT");
    } catch (error) {
      // The script may have ended the transaction itself (a COMMIT inside
      // it, or SQLite rolling back on its own); the original error is the
      // one to report either way.
      await adapter.exec("ROLLBACK").catch(() => {});
      const reason = error instanceof Error ? error.message : String(error);
      throw new MigrationError(owner, migration.id, `failed: ${reason}`, { cause: error });
    }
    report.applied.push({ owner, id: migration.id });
  }
  return report;
}
