import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupFileName, type DatabaseAdapter } from "@tansuhq/core";
import { detectNestedTransactions } from "@tansuhq/sdk";
import { drizzle } from "drizzle-orm/node-sqlite";

export const BUSY_TIMEOUT_MS = 5000;

/**
 * Opens the system of record with node:sqlite under Drizzle 1.0 and sets the
 * connection PRAGMAs ADR 0021 requires. Integers beyond 2^53 make a read
 * throw instead of rounding (ADR 0019).
 */
export function openDatabase(file: string): DatabaseAdapter {
  const client = new DatabaseSync(file);
  client.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};
  `);
  const db = drizzle({ client });
  detectNestedTransactions(db, new AsyncLocalStorage());
  return {
    db,
    async exec(script) {
      client.exec(script);
    },
    async backup(dir, kind = "change") {
      await mkdir(dir, { recursive: true });
      // VACUUM INTO refuses an existing target, so every name is new: the
      // time to the millisecond, plus a random suffix for the same instant.
      const path = join(dir, backupFileName(kind, new Date(), randomUUID().slice(0, 8)));
      client.prepare("VACUUM INTO ?").run(path);
      return path;
    },
    async close() {
      client.close();
    },
  };
}
