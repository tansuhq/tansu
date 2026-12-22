import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  adminExists,
  CORE_MIGRATIONS_OWNER,
  type DatabaseAdapter,
  type PasswordHasher,
  runMigrations,
  runSetup,
} from "@tansuhq/core";
import { runTransaction as transaction } from "@tansuhq/sdk";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { readMigrations } from "../src/migration-files.ts";
import { openDatabase } from "../src/sqlite.ts";

const coreMigrations = join(dirname(fileURLToPath(import.meta.url)), "../../core/migrations");
const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

const open: DatabaseAdapter[] = [];
afterEach(async () => {
  for (const adapter of open.splice(0)) await adapter.close();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tansu-transaction-"));
  const adapter = openDatabase(join(dir, "tansu.sqlite"));
  open.push(adapter);
  await adapter.exec("CREATE TABLE t (v TEXT NOT NULL) STRICT;");
  return adapter;
}

const values = async (adapter: DatabaseAdapter) =>
  (await adapter.db.all<{ v: string }>(sql`SELECT v FROM t ORDER BY rowid`)).map((row) => row.v);

describe("transaction", () => {
  it("rolls back every write when the callback throws after an await", async () => {
    const adapter = await setup();
    await expect(
      transaction(adapter.db, async (tx) => {
        await tx.run(sql`INSERT INTO t (v) VALUES ('a')`);
        await tick();
        await tx.run(sql`INSERT INTO t (v) VALUES ('b')`);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await values(adapter)).toEqual([]);
  });

  it("commits what the callback wrote and returns its value", async () => {
    const adapter = await setup();
    const result = await transaction(adapter.db, async (tx) => {
      await tx.run(sql`INSERT INTO t (v) VALUES ('a')`);
      await tick();
      await tx.run(sql`INSERT INTO t (v) VALUES ('b')`);
      return 2;
    });
    expect(result).toBe(2);
    expect(await values(adapter)).toEqual(["a", "b"]);
  });

  it("runs concurrent transactions one after another", async () => {
    const adapter = await setup();
    const write = (name: string) =>
      transaction(adapter.db, async (tx) => {
        await tx.run(sql`INSERT INTO t (v) VALUES (${`${name}1`})`);
        await tick();
        await tx.run(sql`INSERT INTO t (v) VALUES (${`${name}2`})`);
      });
    const failing = transaction(adapter.db, async (tx) => {
      await tx.run(sql`INSERT INTO t (v) VALUES ('x')`);
      throw new Error("no");
    });
    await Promise.allSettled([write("a"), failing, write("b")]);
    expect(await values(adapter)).toEqual(["a1", "a2", "b1", "b2"]);
  });

  it("refuses a transaction inside another, which rolls back or carries on as it likes", async () => {
    const adapter = await setup();
    const write = (v: string) =>
      transaction(adapter.db, (tx) => Promise.resolve(tx.run(sql`INSERT INTO t (v) VALUES (${v})`)));
    let late: Promise<unknown> = Promise.resolve();
    await transaction(adapter.db, async (tx) => {
      await tx.run(sql`INSERT INTO t (v) VALUES ('outer')`);
      await tick();
      await expect(write("inner")).rejects.toMatchObject({ code: "nested_transaction" });
      // Not awaited: it starts once the outer one is over, so it is not nested.
      late = tick()
        .then(tick)
        .then(() => write("late"));
    });
    await late;
    expect(await values(adapter)).toEqual(["outer", "late"]);
  });

  it("survives a failure that SQLite already rolled back", async () => {
    const adapter = await setup();
    await adapter.exec("CREATE TABLE u (v TEXT NOT NULL UNIQUE ON CONFLICT ROLLBACK) STRICT;");
    await expect(
      transaction(adapter.db, async (tx) => {
        await tx.run(sql`INSERT INTO u (v) VALUES ('a')`);
        await tx.run(sql`INSERT INTO u (v) VALUES ('a')`);
      }),
    ).rejects.toThrow();
    await transaction(adapter.db, async (tx) => {
      await tx.run(sql`INSERT INTO t (v) VALUES ('after')`);
    });
    expect(await values(adapter)).toEqual(["after"]);
  });
});

describe("runSetup", () => {
  it("creates no admin when storing the instance settings fails", async () => {
    const adapter = await setup();
    await runMigrations(adapter, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrations) }], {
      backupDir: join(mkdtempSync(join(tmpdir(), "tansu-transaction-")), "backups"),
    });
    await adapter.exec(`
      CREATE TRIGGER refuse BEFORE INSERT ON _tansu_settings BEGIN SELECT RAISE(ABORT, 'refused'); END;
    `);
    const hasher: PasswordHasher = { hash: async (p) => p, verify: async () => true };
    await expect(
      runSetup(adapter.db, hasher, {
        username: "admin",
        password: "fifteen characters",
        instance: {
          baseCurrency: "EUR",
          currencyExponent: 2,
          language: "en",
          numberLocale: "en-US",
          timeZone: "UTC",
        } as never,
      }),
    ).rejects.toThrow();
    expect(await adminExists(adapter.db)).toBe(false);
  });
});

describe("rule 33", () => {
  it("no source calls Drizzle's db.transaction: multi-statement writes use api.transaction or runTransaction()", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
    const offenders: string[] = [];
    for (const group of ["apps", "packages", "plugins"])
      for (const pkg of readdirSync(join(root, group), { withFileTypes: true })) {
        if (!pkg.isDirectory()) continue;
        const src = join(root, group, pkg.name, "src");
        let entries: import("node:fs").Dirent[];
        try {
          entries = readdirSync(src, { recursive: true, withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name)) continue;
          const file = join(entry.parentPath, entry.name);
          readFileSync(file, "utf8")
            .split("\n")
            .forEach((line, index) => {
              if (/(?<!\bapi)\.transaction\(/.test(line) && !/^\s*(\/\/|\*)/.test(line))
                offenders.push(`${file.slice(root.length + 1)}:${index + 1}`);
            });
        }
      }
    expect(offenders).toEqual([]);
  });
});
