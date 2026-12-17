import { type MigrationSet, sha256Hex } from "./migrations.ts";

// The core's own migrations owner, as index.ts exports it.
const CORE_MIGRATIONS_OWNER = "_tansu";

// Restore from a SQLite file (M2-11): whether a database another Tansu
// wrote can replace this one. The server reads the file; this decides.

export type RestoreRefusal = "not_sqlite" | "corrupt" | "not_tansu" | "newer_schema" | "incompatible";

export type RestoreCandidate =
  | { readable: false; reason: "not_sqlite" | "corrupt" }
  | {
      readable: true;
      /** What `PRAGMA integrity_check` answered, row by row. */
      integrity: readonly string[];
      /** The file's `_tansu_migrations`, or null when it has none. */
      migrations: readonly { owner: string; id: string; checksum: string }[] | null;
    };

export type RestoreCheck =
  | {
      ok: true;
      /** Owners the file has migrations for that this instance does not run: their tables stay, unused. */
      unknownOwners: string[];
      /** Migrations this instance has that the file lacks: they apply at the next boot. */
      pending: number;
    }
  | { ok: false; code: RestoreRefusal; detail: string };

/**
 * Checks a candidate database against the migrations this instance runs: the
 * file must be intact and Tansu's, and record no migration this version lacks
 * or ships with other contents. An older file is fine: what it lacks applies
 * at the next boot.
 */
export async function checkRestore(candidate: RestoreCandidate, sets: readonly MigrationSet[]): Promise<RestoreCheck> {
  if (!candidate.readable)
    return {
      ok: false,
      code: candidate.reason,
      detail: candidate.reason === "not_sqlite" ? "the file is not a SQLite database" : "the file cannot be read",
    };
  if (candidate.integrity.length !== 1 || candidate.integrity[0] !== "ok")
    return { ok: false, code: "corrupt", detail: "the integrity check failed" };
  const rows = candidate.migrations;
  if (!rows?.some((row) => row.owner === CORE_MIGRATIONS_OWNER))
    return { ok: false, code: "not_tansu", detail: "the file has no Tansu migrations" };
  const known = new Map<string, Map<string, string>>();
  for (const set of sets)
    known.set(
      set.owner,
      new Map(await Promise.all(set.migrations.map(async (m) => [m.id, await sha256Hex(m.sql)] as [string, string]))),
    );
  const unknownOwners = new Set<string>();
  const recorded = new Set<string>();
  for (const row of rows) {
    const checksums = known.get(row.owner);
    if (!checksums) {
      unknownOwners.add(row.owner);
      continue;
    }
    const checksum = checksums.get(row.id);
    if (checksum === undefined)
      return { ok: false, code: "newer_schema", detail: `${row.owner}/${row.id} is newer than this version` };
    if (checksum !== row.checksum)
      return { ok: false, code: "incompatible", detail: `${row.owner}/${row.id} differs from this version's` };
    recorded.add(`${row.owner}\u0000${row.id}`);
  }
  let pending = 0;
  for (const set of sets) for (const m of set.migrations) if (!recorded.has(`${set.owner}\u0000${m.id}`)) pending++;
  return { ok: true, unknownOwners: [...unknownOwners].sort(), pending };
}
