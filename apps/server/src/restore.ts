import { randomUUID } from "node:crypto";
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  type ApiEnv,
  checkRestore,
  type DatabaseAdapter,
  errorBody,
  type MigrationSet,
  type RestoreCandidate,
  requireRole,
  type Upload,
} from "@tansuhq/core";
import type { Context, Hono } from "hono";
import type { Installer } from "./install.ts";

// The SQLite half of export and restore (M2-11): the admin downloads the
// whole database, or uploads one to replace it. An upload that passes the
// checks waits as <data>/.restore.sqlite; the next boot swaps it in before
// it opens the database, so the file is never replaced under a connection.

export const DATABASE_FILE = "tansu.sqlite";
export const PENDING_RESTORE = ".restore.sqlite";
/** Where uploads and downloads are staged: inside the data folder, the only one the server may write. */
export const STAGING_DIR = "tmp";
export const SQLITE_TYPE = "application/vnd.sqlite3";
export const RESTORE_UPLOAD: Upload = { path: "/api/_tansu/restore", type: SQLITE_TYPE, maxBytes: 256 * 1024 * 1024 };

const HEADER = "SQLite format 3\u0000";
const SIDE_FILES = ["-wal", "-shm", "-journal"];

const removeWithSideFiles = (file: string) => {
  for (const suffix of ["", ...SIDE_FILES]) rmSync(`${file}${suffix}`, { force: true });
};

function startsLikeSqlite(file: string): boolean {
  const fd = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(HEADER.length);
    return readSync(fd, bytes, 0, bytes.length, 0) === bytes.length && bytes.toString("latin1") === HEADER;
  } finally {
    closeSync(fd);
  }
}

/** Reads what `checkRestore` needs from a file, read-only; anything SQLite refuses reads as corrupt. */
export function inspectDatabaseFile(file: string): RestoreCandidate {
  if (!startsLikeSqlite(file)) return { readable: false, reason: "not_sqlite" };
  let client: DatabaseSync | undefined;
  try {
    client = new DatabaseSync(file, { readOnly: true });
    const integrity = client
      .prepare("PRAGMA integrity_check")
      .all()
      .map((row) => String(Object.values(row)[0]));
    const hasTable = client
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = '_tansu_migrations'")
      .get();
    const migrations = hasTable
      ? client
          .prepare("SELECT plugin_id AS owner, migration_id AS id, checksum FROM _tansu_migrations")
          .all()
          .map((row) => ({ owner: String(row.owner), id: String(row.id), checksum: String(row.checksum) }))
      : null;
    return { readable: true, integrity, migrations };
  } catch {
    return { readable: false, reason: "corrupt" };
  } finally {
    client?.close();
  }
}

/**
 * Swaps a waiting restore in, before the boot opens the database: the old
 * file and its WAL go (a backup of it was taken first), the upload takes its
 * name. Returns whether it did.
 */
export function applyPendingRestore(dataDir: string): boolean {
  const pending = join(dataDir, PENDING_RESTORE);
  if (!existsSync(pending)) return false;
  removeWithSideFiles(join(dataDir, DATABASE_FILE));
  renameSync(pending, join(dataDir, DATABASE_FILE));
  return true;
}

/** Empties the staging folder: what a crash or a cut download left there. */
export function clearStaging(dataDir: string): void {
  rmSync(join(dataDir, STAGING_DIR), { recursive: true, force: true });
}

/**
 * The admin's routes: GET /_tansu/database downloads a fresh copy of the
 * whole database; POST /_tansu/restore takes a SQLite file as the raw body,
 * checks it, takes a backup, and restarts into it.
 */
export function restoreRoutes(
  api: Hono<ApiEnv>,
  options: {
    database: Pick<DatabaseAdapter, "backup">;
    dataDir: string;
    /** The migrations this instance runs: the core's and each loaded plugin's. */
    sets: () => readonly MigrationSet[];
    /** The pre-restore backup; returns its path. */
    backup: () => Promise<string>;
    installer: Pick<Installer, "claim">;
    restart: () => void;
    log: (line: string) => void;
  },
): void {
  const staging = join(options.dataDir, STAGING_DIR);

  api.get("/_tansu/database", requireRole("admin"), async () => {
    const file = await options.database.backup(staging, "manual");
    const name = basename(file).replace("-manual-", "-");
    const stream = createReadStream(file);
    stream.on("close", () => removeWithSideFiles(file));
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      headers: {
        "content-type": SQLITE_TYPE,
        "content-disposition": `attachment; filename="${name}"`,
        "cache-control": "no-store",
      },
    });
  });

  api.post("/_tansu/restore", requireRole("admin"), async (c) => {
    const release = options.installer.claim();
    if (!release) return c.json(errorBody("change_pending", "a plugin change is running or waits for a restart"), 409);
    const upload = join(staging, `restore-${randomUUID()}.sqlite`);
    try {
      const response = await accept(c, upload);
      if (response.status !== 202) release();
      return response;
    } catch (error) {
      release();
      throw error;
    } finally {
      // Gone already when the restore was accepted: the file has its new name.
      removeWithSideFiles(upload);
    }
  });

  /** Checks the upload and puts it in place for the next boot; the caller holds the change slot. */
  async function accept(c: Context<ApiEnv>, upload: string) {
    const refuse = (status: 413 | 422 | 500, code: string, message: string) => c.json(errorBody(code, message), status);
    mkdirSync(staging, { recursive: true });
    const body = c.req.raw.body;
    if (!body) return refuse(422, "not_sqlite", "send the database file as the request body");
    try {
      await pipeline(Readable.fromWeb(body as never), createWriteStream(upload));
    } catch {
      return refuse(413, "payload_too_large", "the upload was cut off or is too large");
    }
    const check = await checkRestore(inspectDatabaseFile(upload), options.sets());
    if (!check.ok) return refuse(422, check.code, check.detail);
    let backup: string;
    try {
      backup = await options.backup();
    } catch {
      return refuse(500, "backup_failed", "the backup of the current database failed; nothing changed");
    }
    renameSync(upload, join(options.dataDir, PENDING_RESTORE));
    options.log(
      JSON.stringify({ level: "info", message: "database restore accepted; restarting", backup: basename(backup) }),
    );
    setImmediate(options.restart);
    return c.json(
      { restarting: true, backup: basename(backup), unknownPlugins: check.unknownOwners, pending: check.pending },
      202,
    );
  }
}
