import { existsSync } from "node:fs";
import { join } from "node:path";
import { argon2idHasher, openDatabase } from "@tansuhq/adapter-node";
import { type PasswordHasher, resetPassword, UserError } from "@tansuhq/core";

// Commands an operator runs inside the container, where holding the host is
// the proof of authority (docs/security-model.md, docs/operations.md):
//   node apps/server/dist/src/admin-main.js reset-password <username>

export const ADMIN_USAGE = "usage: node apps/server/dist/src/admin-main.js reset-password <username>";

type Io = { out: (line: string) => void; err: (line: string) => void };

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
