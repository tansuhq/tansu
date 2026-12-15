import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DatabaseAdapter, MigrationError, type MigrationSet, runMigrations } from "@tansuhq/core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/sqlite.ts";

const open: DatabaseAdapter[] = [];
afterEach(async () => {
  for (const adapter of open.splice(0)) await adapter.close();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tansu-migrations-"));
  const adapter = openDatabase(join(dir, "tansu.sqlite"));
  open.push(adapter);
  const backupDir = join(dir, "backups");
  const backups = () => {
    try {
      return readdirSync(backupDir).length;
    } catch {
      return 0;
    }
  };
  return { adapter, backupDir, backups };
}

const demo = (...migrations: { id: string; sql: string }[]): MigrationSet => ({ owner: "demo", migrations });
const create = { id: "0001_create_rows", sql: "CREATE TABLE demo_rows (id INTEGER PRIMARY KEY);\n" };
const addColumn = {
  id: "0002_add_label",
  sql: "ALTER TABLE demo_rows ADD COLUMN label TEXT;\nCREATE INDEX demo_rows_label ON demo_rows (label);\n",
};

const tables = async (adapter: DatabaseAdapter) =>
  (await adapter.db.all<{ name: string }>(sql`SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name`)).map(
    (row) => row.name,
  );
const records = async (adapter: DatabaseAdapter) =>
  adapter.db.all<{ plugin_id: string; migration_id: string }>(
    sql`SELECT plugin_id, migration_id FROM _tansu_migrations ORDER BY rowid`,
  );

async function failure(run: () => Promise<unknown>): Promise<MigrationError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof MigrationError) return error;
    throw error;
  }
  throw new Error("expected a MigrationError");
}

describe("runMigrations", () => {
  it("applies pending migrations in order, multi-statement ones included, and records them", async () => {
    const { adapter, backupDir } = setup();
    const report = await runMigrations(adapter, [demo(create, addColumn)], { backupDir });
    expect(report.applied).toEqual([
      { owner: "demo", id: "0001_create_rows" },
      { owner: "demo", id: "0002_add_label" },
    ]);
    expect(await tables(adapter)).toEqual(["_tansu_migrations", "demo_rows"]);
    expect(await records(adapter)).toEqual([
      { plugin_id: "demo", migration_id: "0001_create_rows" },
      { plugin_id: "demo", migration_id: "0002_add_label" },
    ]);
    const [row] = await adapter.db.all<{ checksum: string }>(
      sql`SELECT checksum FROM _tansu_migrations WHERE migration_id = '0001_create_rows'`,
    );
    expect(row?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it("applies owners in the order given", async () => {
    const { adapter, backupDir } = setup();
    const other: MigrationSet = { owner: "other", migrations: [{ id: "0001_x", sql: "CREATE TABLE other_x (id);" }] };
    const report = await runMigrations(adapter, [other, demo(create)], { backupDir });
    expect(report.applied.map((a) => a.owner)).toEqual(["other", "demo"]);
  });

  it("is idempotent: a rerun applies nothing and takes no backup", async () => {
    const { adapter, backupDir, backups } = setup();
    await runMigrations(adapter, [demo(create)], { backupDir });
    expect(backups()).toBe(1);
    const again = await runMigrations(adapter, [demo(create)], { backupDir });
    expect(again).toEqual({ applied: [], backup: null });
    expect(backups()).toBe(1);
  });

  it("takes one backup before applying, only when something is pending", async () => {
    const { adapter, backupDir, backups } = setup();
    await runMigrations(adapter, [demo(create)], { backupDir });
    await adapter.db.run(sql`INSERT INTO demo_rows (id) VALUES (1)`);
    const report = await runMigrations(adapter, [demo(create, addColumn)], { backupDir });
    expect(backups()).toBe(2);
    expect(report.backup).toMatch(/\.sqlite$/);
  });

  it("refuses to run when an applied migration changed, naming owner and migration", async () => {
    const { adapter, backupDir, backups } = setup();
    await runMigrations(adapter, [demo(create)], { backupDir });
    const edited = { ...create, sql: `${create.sql}-- tweak\n` };
    const error = await failure(() => runMigrations(adapter, [demo(edited, addColumn)], { backupDir }));
    expect(error.message).toBe(
      "migrations: demo/0001_create_rows: changed after it was applied; a shipped migration never changes (rule 13)",
    );
    expect(await records(adapter)).toHaveLength(1);
    expect(backups()).toBe(1);
  });

  it("refuses to run when an applied migration is missing", async () => {
    const { adapter, backupDir } = setup();
    await runMigrations(adapter, [demo(create, addColumn)], { backupDir });
    const error = await failure(() => runMigrations(adapter, [demo(create)], { backupDir }));
    expect(error.message).toBe("migrations: demo/0002_add_label: applied but missing from the package");
  });

  it("ignores records of owners that are not passed in", async () => {
    const { adapter, backupDir } = setup();
    await runMigrations(adapter, [demo(create)], { backupDir });
    await expect(runMigrations(adapter, [], { backupDir })).resolves.toEqual({ applied: [], backup: null });
  });

  it("refuses a gap before touching the database", async () => {
    const { adapter, backupDir, backups } = setup();
    const error = await failure(() =>
      runMigrations(adapter, [demo(create, { id: "0003_late", sql: "SELECT 1;" })], { backupDir }),
    );
    expect(error.migrationId).toBe("0003_late");
    expect(backups()).toBe(0);
  });

  it("refuses the same owner twice", async () => {
    const { adapter, backupDir } = setup();
    const error = await failure(() => runMigrations(adapter, [demo(create), demo(create)], { backupDir }));
    expect(error.message).toBe("migrations: demo: listed twice");
  });

  it("rolls back only the migration that fails, keeps the earlier ones, and stops", async () => {
    const { adapter, backupDir } = setup();
    const broken = { id: "0002_broken", sql: "CREATE TABLE demo_half (id);\nINSERT INTO no_such_table VALUES (1);\n" };
    const after = { id: "0003_after", sql: "CREATE TABLE demo_after (id);" };
    const error = await failure(() => runMigrations(adapter, [demo(create, broken, after)], { backupDir }));
    expect(error.owner).toBe("demo");
    expect(error.migrationId).toBe("0002_broken");
    expect(error.message).toMatch(/^migrations: demo\/0002_broken: failed: .*no_such_table/);
    expect(await tables(adapter)).toEqual(["_tansu_migrations", "demo_rows"]);
    expect(await records(adapter)).toEqual([{ plugin_id: "demo", migration_id: "0001_create_rows" }]);
  });

  it("still names the failing migration when the script ended the transaction itself", async () => {
    const { adapter, backupDir } = setup();
    const rogue = { id: "0001_rogue", sql: "COMMIT;\nINSERT INTO no_such_table VALUES (1);\n" };
    const error = await failure(() => runMigrations(adapter, [demo(rogue)], { backupDir }));
    expect(error.migrationId).toBe("0001_rogue");
    expect(error.message).toMatch(/no_such_table/);
  });
});
