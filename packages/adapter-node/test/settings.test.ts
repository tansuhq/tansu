import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CORE_MIGRATIONS_OWNER,
  type DatabaseAdapter,
  readPluginConfig,
  readPluginConfigs,
  runMigrations,
  settings,
  writePluginConfig,
} from "@tansuhq/core";
import { sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, describe, expect, it } from "vitest";
import { readMigrations } from "../src/migration-files.ts";
import { openDatabase } from "../src/sqlite.ts";

const coreMigrations = join(dirname(fileURLToPath(import.meta.url)), "../../core/migrations");
const open: DatabaseAdapter[] = [];
afterEach(async () => {
  for (const adapter of open.splice(0)) await adapter.close();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tansu-settings-"));
  const adapter = openDatabase(join(dir, "tansu.sqlite"));
  open.push(adapter);
  await runMigrations(adapter, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrations) }], {
    backupDir: join(dir, "backups"),
  });
  return adapter;
}

describe("_tansu_settings", () => {
  it("matches its Drizzle definition", async () => {
    const adapter = await setup();
    const config = getTableConfig(settings);
    const columns = await adapter.db.all<{ name: string; notnull: number; pk: number }>(
      sql`SELECT name, "notnull", pk FROM pragma_table_info(${config.name})`,
    );
    expect(columns.map((c) => c.name).sort()).toEqual(config.columns.map((c) => c.name).sort());
    expect(columns.filter((c) => c.pk > 0).map((c) => c.name)).toEqual(["owner", "key"]);
    expect(columns.every((c) => c.notnull)).toBe(true);
  });

  it("refuses a value that is not JSON", async () => {
    const adapter = await setup();
    await expect(
      adapter.exec("INSERT INTO _tansu_settings (owner, key, value, updated_at) VALUES ('x', 'config', '{', 't')"),
    ).rejects.toThrow();
  });
});

describe("plugin configuration", () => {
  it("reads an empty object for a plugin that has none, then what was written, replaced on each write", async () => {
    const { db } = await setup();
    expect(await readPluginConfig(db, "ledger")).toEqual({});
    await writePluginConfig(db, "ledger", { target: 1 }, new Date("2026-01-01T00:00:00Z"));
    await writePluginConfig(db, "ledger", { target: 2, on: true }, new Date("2026-01-02T00:00:00Z"));
    await writePluginConfig(db, "notes", { mode: "fast" }, new Date("2026-01-02T00:00:00Z"));
    expect(await readPluginConfig(db, "ledger")).toEqual({ target: 2, on: true });
    expect(await readPluginConfigs(db)).toEqual(
      new Map([
        ["ledger", { target: 2, on: true }],
        ["notes", { mode: "fast" }],
      ]),
    );
    const rows = await db.select().from(settings).all();
    expect(rows.find((row) => row.owner === "ledger")?.updatedAt).toBe("2026-01-02T00:00:00.000Z");
  });
});
