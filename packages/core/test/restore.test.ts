import { describe, expect, it } from "vitest";
import { type MigrationSet, sha256Hex } from "../src/migrations.ts";
import { checkRestore, type RestoreCandidate } from "../src/restore.ts";

// Restore from a SQLite file (M2-11): which files may replace the database.

const core: MigrationSet = {
  owner: "_tansu",
  migrations: [
    { id: "0001_init", sql: "CREATE TABLE a (x INTEGER);" },
    { id: "0002_more", sql: "CREATE TABLE b (x INTEGER);" },
  ],
};
const goals: MigrationSet = {
  owner: "goals",
  migrations: [{ id: "0001_init", sql: "CREATE TABLE goals (x INTEGER);" }],
};

async function rows(set: MigrationSet, count = set.migrations.length) {
  return Promise.all(
    set.migrations.slice(0, count).map(async (m) => ({ owner: set.owner, id: m.id, checksum: await sha256Hex(m.sql) })),
  );
}
const file = (
  migrations: Extract<RestoreCandidate, { readable: true }>["migrations"],
  integrity = ["ok"],
): RestoreCandidate => ({
  readable: true,
  integrity,
  migrations,
});

describe("checkRestore", () => {
  it("accepts an older file of this instance, counting what will apply and what no plugin here uses", async () => {
    const result = await checkRestore(
      file([...(await rows(core, 1)), { owner: "budget", id: "0001_init", checksum: "c" }]),
      [core, goals],
    );
    expect(result).toEqual({ ok: true, unknownOwners: ["budget"], pending: 2 });
    expect(await checkRestore(file([...(await rows(core)), ...(await rows(goals))]), [core, goals])).toEqual({
      ok: true,
      unknownOwners: [],
      pending: 0,
    });
  });

  it("passes on what the server could not read", async () => {
    expect(await checkRestore({ readable: false, reason: "not_sqlite" }, [core])).toMatchObject({
      ok: false,
      code: "not_sqlite",
    });
    expect(await checkRestore({ readable: false, reason: "corrupt" }, [core])).toMatchObject({
      ok: false,
      code: "corrupt",
    });
  });

  it("refuses a failed integrity check and a database that is not Tansu's", async () => {
    expect(await checkRestore(file(await rows(core), ["row 3 missing from index"]), [core])).toMatchObject({
      code: "corrupt",
    });
    expect(await checkRestore(file(await rows(core), []), [core])).toMatchObject({ code: "corrupt" });
    expect(await checkRestore(file(null), [core])).toMatchObject({ code: "not_tansu" });
    expect(await checkRestore(file(await rows(goals)), [core, goals])).toMatchObject({ code: "not_tansu" });
  });

  it("refuses a newer schema and a migration that differs from this version's", async () => {
    const newer = [...(await rows(core)), { owner: "_tansu", id: "0003_future", checksum: "f" }];
    expect(await checkRestore(file(newer), [core])).toEqual({
      ok: false,
      code: "newer_schema",
      detail: "_tansu/0003_future is newer than this version",
    });
    const plugin = [...(await rows(core)), { owner: "goals", id: "0002_future", checksum: "f" }];
    expect(await checkRestore(file(plugin), [core, goals])).toMatchObject({ code: "newer_schema" });
    const changed = [...(await rows(core, 1)), { owner: "_tansu", id: "0002_more", checksum: "other" }];
    expect(await checkRestore(file(changed), [core])).toMatchObject({ code: "incompatible" });
  });
});
