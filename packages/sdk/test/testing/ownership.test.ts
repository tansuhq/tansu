import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkTableOwnership, foreignTablesInSource, foreignTablesInSql } from "../../src/testing/ownership.ts";

const tablesOf = (found: { table: string }[]) => found.map((violation) => violation.table);

describe("foreignTablesInSql (rule 19)", () => {
  it("accepts a migration that touches only the plugin's own tables", () => {
    const sql = `
      -- FROM other_table in a comment is ignored
      CREATE TABLE IF NOT EXISTS tide_log_entries (id INTEGER PRIMARY KEY, note TEXT DEFAULT 'FROM x') STRICT;
      CREATE UNIQUE INDEX tide_log_by_day ON tide_log_entries (day);
      ALTER TABLE tide_log_entries ADD COLUMN height INTEGER;
      INSERT OR IGNORE INTO "tide_log_entries" (id) VALUES (1);
      UPDATE OR REPLACE tide_log_entries SET note = 'JOIN y' WHERE id IN (SELECT id FROM tide_log_entries t);
      WITH recent(id) AS (SELECT id FROM tide_log_entries), older AS (SELECT 1)
        SELECT * FROM recent JOIN older ON 1, json_each('[1]') AS j;
      SELECT * FROM (SELECT 1) AS sub, main.tide_log_entries AS e;
      CREATE TRIGGER tide_log_touch AFTER UPDATE OF note ON tide_log_entries BEGIN SELECT 1; END;
      DELETE FROM tide_log_entries /* JOIN z */;
      CREATE TABLE tide_log_links (entry INTEGER REFERENCES tide_log_entries (id));
    `;
    expect(foreignTablesInSql(sql, "tide-log")).toEqual([]);
  });

  it("flags a foreign table in FROM, JOIN, INSERT, UPDATE, CREATE, ALTER, DROP and REFERENCES", () => {
    const sql = [
      "SELECT * FROM expenses_items;",
      "SELECT * FROM tide_log_entries e LEFT JOIN budget_lines b ON 1;",
      "SELECT * FROM tide_log_entries, `asset_rows` AS a;",
      "INSERT INTO _tansu_users (name) VALUES ('x');",
      "REPLACE INTO goals_targets VALUES (1);",
      "UPDATE [prices_quotes] SET x = 1;",
      "CREATE TABLE shared (id INTEGER);",
      "CREATE TEMP TABLE IF NOT EXISTS tidelog_scratch (id INTEGER);",
      "CREATE INDEX idx_any ON other_things (id);",
      "CREATE VIEW everything AS SELECT 1;",
      "ALTER TABLE tide_log_entries RENAME TO entries;",
      "DROP TABLE IF EXISTS main.sqlite_sequence;",
      "CREATE TABLE tide_log_x (id INTEGER REFERENCES _tansu_users (id));",
    ].join("\n");
    expect(tablesOf(foreignTablesInSql(sql, "tide-log"))).toEqual([
      "expenses_items",
      "budget_lines",
      "asset_rows",
      "_tansu_users",
      "goals_targets",
      "prices_quotes",
      "shared",
      "tidelog_scratch",
      "idx_any",
      "other_things",
      "everything",
      "entries",
      "sqlite_sequence",
      "_tansu_users",
    ]);
  });

  it("reports the line and the clause of each finding", () => {
    const [first] = foreignTablesInSql("SELECT 1;\n\nSELECT *\n  FROM other_rows;", "tide-log");
    expect(first).toEqual({ table: "other_rows", line: 4, clause: "FROM" });
  });

  it("does not treat a table whose name only starts with the id as the plugin's", () => {
    expect(tablesOf(foreignTablesInSql("SELECT * FROM tide_logbook;", "tide-log"))).toEqual(["tide_logbook"]);
    expect(tablesOf(foreignTablesInSql("SELECT * FROM TIDE_LOG_ENTRIES;", "tide-log"))).toEqual([]);
  });

  it("survives unterminated strings, comments and quoted names", () => {
    expect(() => foreignTablesInSql("SELECT 'open", "tide-log")).not.toThrow();
    expect(() => foreignTablesInSql('SELECT "open', "tide-log")).not.toThrow();
    expect(() => foreignTablesInSql("/* open", "tide-log")).not.toThrow();
    expect(() => foreignTablesInSql("SELECT * FROM", "tide-log")).not.toThrow();
    expect(tablesOf(foreignTablesInSql("SELECT 'it''s' FROM [other]", "tide-log"))).toEqual(["other"]);
  });
});

describe("foreignTablesInSource (rule 19)", () => {
  it("flags tables() with another plugin's id and sqliteTable() with an unprefixed name", () => {
    const source = [
      'const own = tables("tide-log")("entries", {});',
      "const theirs = tables('expenses')('items', {});",
      'const raw = sqliteTable("tide_log_raw", {});',
      "const bare = sqliteTable(`budget_lines`, {});",
    ].join("\n");
    expect(foreignTablesInSource(source, "tide-log")).toEqual([
      { table: "expenses_*", line: 2, clause: "tables()" },
      { table: "budget_lines", line: 4, clause: "sqliteTable()" },
    ]);
  });

  it("checks SQL in sql`` templates, with interpolations as parameters", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the string is TypeScript source with an interpolation.
    const source = "const rows = await db.all(sql`SELECT * FROM tide_log_entries JOIN other_rows ON ${id}`);";
    expect(foreignTablesInSource(source, "tide-log")).toEqual([{ table: "other_rows", line: 1, clause: "JOIN" }]);
  });

  it("stays fast on many unclosed interpolations", () => {
    const started = performance.now();
    foreignTablesInSource(`sql\`${"${".repeat(200_000)}\``, "tide-log");
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("checkTableOwnership", () => {
  const fixtures = join(import.meta.dirname, "fixtures");

  it("passes a plugin that keeps to its own tables", async () => {
    expect(await checkTableOwnership(join(fixtures, "tide-log"))).toEqual([]);
  });

  it("lists every foreign table in migrations and sources, with the file", async () => {
    expect(await checkTableOwnership(join(fixtures, "trespasser"))).toEqual([
      { file: "migrations/0001_create_notes.sql", line: 3, table: "tide_log_entries", clause: "FROM" },
      { file: "src/index.ts", line: 4, table: "tide_log_*", clause: "tables()" },
    ]);
  });

  it("refuses a directory without a plugin manifest", async () => {
    await expect(checkTableOwnership(fixtures)).rejects.toThrow(/package\.json/);
  });
});
