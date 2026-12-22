import { DatabaseSync } from "node:sqlite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type HostApi, runTransaction } from "../../src/index.ts";

// The queue, the nesting check and SQLite's own rollbacks are held by
// packages/adapter-node/test/transaction.test.ts, on a real file.

let client: DatabaseSync;
let db: HostApi["db"];
beforeEach(() => {
  client = new DatabaseSync(":memory:");
  client.exec("CREATE TABLE t (v TEXT NOT NULL) STRICT;");
  db = drizzle({ client }) as unknown as HostApi["db"];
});
afterEach(() => client.close());

describe("runTransaction on a database without a nesting check", () => {
  it("commits what resolves and undoes what throws", async () => {
    const write = (v: string) => db.run(sql`INSERT INTO t (v) VALUES (${v})`);
    expect(
      await runTransaction(db, async () => {
        await write("kept");
        return 1;
      }),
    ).toBe(1);
    await expect(
      runTransaction(db, async () => {
        await write("lost");
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    expect(client.prepare("SELECT v FROM t").all()).toEqual([{ v: "kept" }]);
  });
});
