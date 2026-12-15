import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "@tansuhq/adapter-node";
import { type DatabaseAdapter, runMigrations } from "@tansuhq/core";
import type { Hono } from "hono";
import { createServer } from "./http.ts";

export type Booted = { app: Hono; database: DatabaseAdapter; close: () => Promise<void> };

/**
 * Boot steps 2 and 4 of docs/architecture/overview.md (plugins join in
 * M1-13): the app answers /health from the moment `listen` gets it, opens
 * the system of record under `dataDir`, applies migrations, and only then
 * answers /ready with 200.
 */
export async function boot({
  dataDir,
  webRoot,
  listen = () => {},
}: {
  dataDir: string;
  webRoot: string;
  listen?: (app: Hono) => void;
}): Promise<Booted> {
  const { app, markReady } = createServer({ webRoot });
  listen(app);
  mkdirSync(dataDir, { recursive: true });
  const database = openDatabase(join(dataDir, "tansu.sqlite"));
  try {
    // The core has no migrations of its own yet; plugins add theirs in M1-13.
    await runMigrations(database, [], { backupDir: join(dataDir, "backups") });
  } catch (error) {
    await database.close();
    throw error;
  }
  markReady();
  return { app, database, close: () => database.close() };
}
