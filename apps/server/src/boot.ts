import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { getConnInfo } from "@hono/node-server/conninfo";
import { argon2idHasher, openDatabase, readMigrations } from "@tansuhq/adapter-node";
import {
  CORE_MIGRATIONS_OWNER,
  createApi,
  type DatabaseAdapter,
  type PasswordHasher,
  runMigrations,
} from "@tansuhq/core";
import type { Hono } from "hono";
import { createServer } from "./http.ts";

export type Booted = { app: Hono; database: DatabaseAdapter; close: () => Promise<void> };

/** The core's own migrations, shipped beside its package.json. */
export const coreMigrationsDir = () =>
  join(dirname(createRequire(import.meta.url).resolve("@tansuhq/core/package.json")), "migrations");

/**
 * Boot steps 2 and 4 of docs/architecture/overview.md (plugins join in
 * M1-13): the app answers /health from the moment `listen` gets it, opens
 * the system of record under `dataDir`, applies the core's migrations,
 * mounts the API, and only then answers /ready with 200.
 */
export async function boot({
  dataDir,
  webRoot,
  publicUrl,
  listen = () => {},
  hasher = argon2idHasher(),
}: {
  dataDir: string;
  webRoot: string;
  /** TANSU_PUBLIC_URL: when https, the session cookie is Secure with the __Host- prefix. */
  publicUrl?: string | null | undefined;
  listen?: (app: Hono) => void;
  hasher?: PasswordHasher;
}): Promise<Booted> {
  const { app, markReady, mountApi } = createServer({ webRoot });
  listen(app);
  mkdirSync(dataDir, { recursive: true });
  const database = openDatabase(join(dataDir, "tansu.sqlite"));
  try {
    await runMigrations(database, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrationsDir()) }], {
      backupDir: join(dataDir, "backups"),
    });
  } catch (error) {
    await database.close();
    throw error;
  }
  mountApi(
    createApi({
      db: database.db,
      hasher,
      secure: publicUrl?.startsWith("https:") ?? false,
      // Requests built in tests have no socket behind them.
      clientAddress: (c) => {
        try {
          return getConnInfo(c).remote.address;
        } catch {
          return undefined;
        }
      },
    }),
  );
  markReady();
  return { app, database, close: () => database.close() };
}
