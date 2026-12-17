import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/sqlite.ts";

const opened: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const database of opened.splice(0)) await database.close();
});

function open(file = join(mkdtempSync(join(tmpdir(), "tansu-sqlite-")), "tansu.sqlite")) {
  const database = openDatabase(file);
  opened.push(database);
  return { database, file };
}

// Drizzle's sync driver throws from the call itself and wraps the driver's
// error as `cause`; this returns that cause whichever way it fails.
async function driverError(query: () => unknown): Promise<{ code?: string; errcode?: number }> {
  try {
    await query();
  } catch (error) {
    return (error as { cause?: { code?: string; errcode?: number } }).cause ?? {};
  }
  throw new Error("the query did not fail");
}

const pragma = async (database: ReturnType<typeof openDatabase>, name: string) =>
  Object.values((await database.db.get<Record<string, unknown>>(sql.raw(`PRAGMA ${name}`))) ?? {})[0];

describe("openDatabase", () => {
  it("sets WAL, synchronous NORMAL, foreign keys and a busy timeout", async () => {
    const { database, file } = open();
    expect(await pragma(database, "journal_mode")).toBe("wal");
    expect(await pragma(database, "synchronous")).toBe(1); // NORMAL
    expect(await pragma(database, "foreign_keys")).toBe(1);
    expect(await pragma(database, "busy_timeout")).toBe(5000);
    await database.db.run(sql`CREATE TABLE t (id INTEGER PRIMARY KEY)`);
    expect(existsSync(`${file}-wal`)).toBe(true);
  });

  it("enforces foreign keys", async () => {
    const { database } = open();
    await database.db.run(sql`CREATE TABLE parent (id INTEGER PRIMARY KEY)`);
    await database.db.run(
      sql`CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent(id))`,
    );
    const cause = await driverError(() => database.db.run(sql`INSERT INTO child (id, parent_id) VALUES (1, 42)`));
    expect(cause.errcode).toBe(787); // SQLITE_CONSTRAINT_FOREIGNKEY
  });

  it("throws on an integer above 2^53 instead of rounding it", async () => {
    const { database } = open();
    const cause = await driverError(() => database.db.get(sql`SELECT 9007199254740993 AS v`));
    expect(cause.code).toBe("ERR_OUT_OF_RANGE");
    expect(await database.db.get(sql`SELECT 9007199254740991 AS v`)).toEqual({ v: 9007199254740991 });
  });

  it("refuses a second use after close", async () => {
    const { database } = open();
    await database.close();
    opened.splice(opened.indexOf(database), 1);
    const cause = await driverError(() => database.db.get(sql`SELECT 1 AS v`));
    expect(cause.code).toBe("ERR_INVALID_STATE");
  });
});

describe("backup", () => {
  it("writes a snapshot that opens with the same rows", async () => {
    const { database, file } = open();
    await database.db.run(sql`CREATE TABLE demo_rows (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL)`);
    for (let id = 1; id <= 3; id++)
      await database.db.run(sql`INSERT INTO demo_rows (id, amount) VALUES (${id}, ${id * 1000})`);

    const dir = join(dirname(file), "backups", "nested");
    const path = await database.backup(dir);
    expect(dirname(path)).toBe(dir);
    expect(basename(path)).toMatch(/^tansu-change-\d{8}T\d{9}Z-[0-9a-f]{8}\.sqlite$/);
    expect(basename(await database.backup(dir, "scheduled"))).toMatch(/^tansu-scheduled-/);

    const copy = new DatabaseSync(path, { readOnly: true });
    try {
      expect(copy.prepare("SELECT id, amount FROM demo_rows ORDER BY id").all()).toEqual([
        { id: 1, amount: 1000 },
        { id: 2, amount: 2000 },
        { id: 3, amount: 3000 },
      ]);
    } finally {
      copy.close();
    }
  });

  it("gives two backups taken in the same millisecond different names", async () => {
    const { database, file } = open();
    const dir = join(dirname(file), "backups");
    const [first, second] = await Promise.all([database.backup(dir), database.backup(dir)]);
    expect(first).not.toBe(second);
    expect(existsSync(first)).toBe(true);
    expect(existsSync(second)).toBe(true);
  });

  it("copes with a quote in the directory name", async () => {
    const { database, file } = open();
    const path = await database.backup(join(dirname(file), "it's"));
    expect(existsSync(path)).toBe(true);
  });
});
