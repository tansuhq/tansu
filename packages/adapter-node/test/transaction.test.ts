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
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("a query made outside an open transaction", () => {
  const t = sqliteTable("t", { v: text("v").notNull() });

  /** A transaction that writes `inside`, pauses until `resume`, then ends as told. */
  function paused(adapter: DatabaseAdapter, end: "commit" | "fail" = "fail") {
    let resume = () => {};
    const pause = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let begun = () => {};
    const started = new Promise<void>((resolve) => {
      begun = resolve;
    });
    const done = transaction(adapter.db, async (tx) => {
      await tx.run(sql`INSERT INTO t (v) VALUES ('inside')`);
      begun();
      await pause;
      if (end === "fail") throw new Error("boom");
    }).catch((error: Error) => error.message);
    return { started, resume: () => resume(), done };
  }

  it.each<[string, (adapter: DatabaseAdapter) => unknown]>([
    ["raw", (adapter) => adapter.db.run(sql`INSERT INTO t (v) VALUES ('outside')`)],
    ["built", (adapter) => adapter.db.insert(t).values({ v: "outside" })],
    ["built, with run()", (adapter) => adapter.db.insert(t).values({ v: "outside" }).run()],
    ["prepared earlier", (adapter) => adapter.db.insert(t).values({ v: "outside" }).prepare().run()],
    ["a script", (adapter) => adapter.exec("INSERT INTO t (v) VALUES ('outside');")],
  ])("keeps its write when the transaction rolls back: %s", async (_, write) => {
    const adapter = await setup();
    const open = paused(adapter);
    await open.started;
    const outside = (async () => write(adapter))();
    await tick();
    open.resume();
    expect(await open.done).toBe("boom");
    await outside;
    expect(await values(adapter)).toEqual(["outside"]);
  });

  it("does not see what the transaction has not committed", async () => {
    const adapter = await setup();
    const open = paused(adapter);
    await open.started;
    const read = adapter.db.select().from(t);
    const rows = (async () => await read)();
    await tick();
    open.resume();
    await open.done;
    expect(await rows).toEqual([]);
  });

  it("waits again when another transaction starts first", async () => {
    const adapter = await setup();
    const first = paused(adapter);
    await first.started;
    const second = paused(adapter);
    const outside = (async () => adapter.db.run(sql`INSERT INTO t (v) VALUES ('outside')`))();
    first.resume();
    await first.done;
    await second.started;
    second.resume();
    await Promise.all([second.done, outside]);
    expect(await values(adapter)).toEqual(["outside"]);
  });

  it("holds work a finished transaction left behind", async () => {
    const adapter = await setup();
    let late: Promise<unknown> = Promise.resolve();
    let go = () => {};
    const signal = new Promise<void>((resolve) => {
      go = resolve;
    });
    await transaction(adapter.db, async () => {
      late = signal.then(() => adapter.db.run(sql`INSERT INTO t (v) VALUES ('late')`));
    });
    const open = paused(adapter);
    await open.started;
    go();
    await tick();
    open.resume();
    await Promise.all([open.done, late]);
    expect(await values(adapter)).toEqual(["late"]);
  });

  it("lets a backup wait for the transaction", async () => {
    const adapter = await setup();
    const open = paused(adapter, "commit");
    await open.started;
    const backup = adapter.backup(mkdtempSync(join(tmpdir(), "tansu-transaction-")));
    await new Promise((resolve) => setTimeout(resolve, 30));
    open.resume();
    await open.done;
    const copy = openDatabase(await backup);
    expect(await values(copy)).toEqual(["inside"]);
    await copy.close();
  });

  it("gives up after five seconds, so a transaction waiting for it can fail and end", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const adapter = await setup();
      let outside: Promise<unknown> = Promise.resolve();
      let begun = () => {};
      const started = new Promise<void>((resolve) => {
        begun = resolve;
      });
      let share = () => {};
      const shared = new Promise<void>((resolve) => {
        share = resolve;
      });
      const stuck = transaction(adapter.db, async (tx) => {
        await tx.run(sql`INSERT INTO t (v) VALUES ('inside')`);
        begun();
        await shared;
        await outside;
      });
      await started;
      outside = (async () => adapter.db.run(sql`INSERT INTO t (v) VALUES ('outside')`))();
      share();
      const ended = expect(stuck).rejects.toMatchObject({ code: "transaction_timeout" });
      await vi.advanceTimersByTimeAsync(5000);
      await ended;
      expect(await values(adapter)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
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
