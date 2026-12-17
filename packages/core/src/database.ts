import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import type { BackupKind } from "./backups.ts";

/**
 * The database as the core sees it: Drizzle's asynchronous SQLite API,
 * which the node:sqlite, better-sqlite3 and D1 drivers all implement
 * (ADR 0021). The driver itself is opened only by a platform adapter.
 */
export type Database = SQLiteAsyncDatabase<"sync" | "async", unknown>;

/** What a platform gives the core to reach the system of record (ADR 0001). */
export interface DatabaseAdapter {
  readonly db: Database;
  /**
   * Runs a script of one or more SQL statements, as a migration file holds,
   * on the same connection as `db`. Drizzle's `run` takes one statement.
   */
  exec(script: string): Promise<void>;
  /**
   * Writes a consistent snapshot of the whole database into `dir` (created
   * if missing) under a name no earlier snapshot used, `backupFileName` of
   * `kind` ("change" when omitted), and returns its path.
   */
  backup(dir: string, kind?: BackupKind): Promise<string>;
  /** Closes the connection; the adapter cannot be used afterwards. */
  close(): Promise<void>;
}
