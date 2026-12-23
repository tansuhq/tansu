import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { argon2idHasher, openDatabase } from "@tansuhq/adapter-node";
import {
  configFromEnvironment,
  type Environment,
  type PasswordHasher,
  resetPassword,
  UserError,
  variableStates,
} from "@tansuhq/core";
import { coreMigrationsDir, coreVersion } from "./boot.ts";
import { buildDiagnostics } from "./diagnostics.ts";

// Commands an operator runs inside the container, where holding the host is
// the proof of authority (docs/security-model.md, docs/operations.md):
//   node apps/server/dist/src/admin-main.js reset-password <username>
//   node apps/server/dist/src/admin-main.js diagnostics

export const ADMIN_USAGE = "usage: node apps/server/dist/src/admin-main.js reset-password <username> | diagnostics";

type Io = { out: (line: string) => void; err: (line: string) => void };

/**
 * Prints the diagnostics bundle. It is for the server that does not start, so
 * a configuration the server refuses is reported instead of stopping here:
 * the problems name variables, never values.
 */
export async function runDiagnostics(
  env: Environment,
  { io, standardPluginsDir }: { io: Io; standardPluginsDir: string },
): Promise<number> {
  const config = configFromEnvironment(env, (path) => readFileSync(path, "utf8"));
  const bundle = await buildDiagnostics({
    from: "command",
    dataDir: config.ok ? config.config.dataDir : env.TANSU_DATA_DIR || "/data",
    coreVersion: coreVersion(),
    coreMigrations: coreMigrationsDir(),
    standardPluginsDir,
    configuration: { variables: variableStates(env), problems: config.ok ? [] : config.errors },
  });
  io.out(JSON.stringify(bundle, null, 2));
  return 0;
}

/** Runs one admin command against the instance in `dataDir`; returns the exit code. */
export async function runAdmin(
  args: readonly string[],
  { dataDir, io, hasher = argon2idHasher() }: { dataDir: string; io: Io; hasher?: PasswordHasher },
): Promise<number> {
  const [command, username, ...rest] = args;
  if (command !== "reset-password" || !username || rest.length > 0) {
    io.err(ADMIN_USAGE);
    return 2;
  }
  const file = join(dataDir, "tansu.sqlite");
  if (!existsSync(file)) {
    io.err(`admin: no instance in ${dataDir}; set TANSU_DATA_DIR`);
    return 1;
  }
  const database = openDatabase(file);
  try {
    const password = await resetPassword(database.db, hasher, username);
    io.out(`New password for ${username}: ${password}`);
    io.out("Their sessions are signed out and their second factor is off. Change the password after logging in.");
    return 0;
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    io.err(`admin: ${error.message}`);
    return 1;
  } finally {
    await database.close();
  }
}
