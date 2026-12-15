import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkMigrations } from "../check-migrations.mjs";

const git = (root, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", "-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

// A fixture repository whose `main` holds `files`; the test then edits the
// working tree on a branch, as a PR would.
function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "tansu-migrations-ci-"));
  git(root, "init", "-q", "-b", "main");
  write(root, { "README.md": "fixture\n", ...files });
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "main");
  git(root, "checkout", "-q", "-b", "slice");
  return root;
}

function write(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    if (content === null) rmSync(full);
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
}

const shipped = {
  "packages/core/migrations/0001_create_settings.sql": "CREATE TABLE _tansu_settings (k TEXT);\n",
  "plugins/demo/migrations/0001_create_rows.sql": "CREATE TABLE demo_rows (id INTEGER);\n",
};

test("a new migration appended after the shipped ones passes", () => {
  const root = repo(shipped);
  write(root, { "plugins/demo/migrations/0002_add_label.sql": "ALTER TABLE demo_rows ADD COLUMN label TEXT;\n" });
  assert.deepEqual(checkMigrations(root, "main"), []);
});

test("a changed shipped migration fails", () => {
  const root = repo(shipped);
  write(root, { "plugins/demo/migrations/0001_create_rows.sql": "CREATE TABLE demo_rows (id INTEGER, x TEXT);\n" });
  assert.deepEqual(checkMigrations(root, "main"), [
    "plugins/demo/migrations/0001_create_rows.sql: changed since main; a shipped migration never changes (rule 13)",
  ]);
});

test("a committed change is caught too, not only a working-tree edit", () => {
  const root = repo(shipped);
  write(root, {
    "packages/core/migrations/0001_create_settings.sql": "CREATE TABLE _tansu_settings (k TEXT, v TEXT);\n",
  });
  git(root, "commit", "-q", "-am", "edit");
  assert.equal(checkMigrations(root, "main").length, 1);
});

test("a deleted or renamed shipped migration fails", () => {
  const root = repo(shipped);
  write(root, {
    "plugins/demo/migrations/0001_create_rows.sql": null,
    "plugins/demo/migrations/0001_make_rows.sql": "CREATE TABLE demo_rows (id INTEGER);\n",
  });
  assert.deepEqual(checkMigrations(root, "main"), [
    "plugins/demo/migrations/0001_create_rows.sql: deleted or renamed since main; a shipped migration never changes (rule 13)",
  ]);
});

test("a gap, a duplicate number, a start after 0001 and a bad name fail", () => {
  const root = repo({});
  write(root, {
    "plugins/gap/migrations/0001_a.sql": "SELECT 1;\n",
    "plugins/gap/migrations/0003_c.sql": "SELECT 1;\n",
    "plugins/dup/migrations/0001_a.sql": "SELECT 1;\n",
    "plugins/dup/migrations/0001_b.sql": "SELECT 1;\n",
    "plugins/late/migrations/0002_b.sql": "SELECT 1;\n",
    "plugins/names/migrations/0001_Create.sql": "SELECT 1;\n",
    "plugins/names/migrations/notes.md": "x\n",
  });
  assert.deepEqual(checkMigrations(root, "main"), [
    "plugins/dup/migrations/0001_b.sql: expected number 0002; numbers run from 0001 without gaps",
    "plugins/gap/migrations/0003_c.sql: expected number 0002; numbers run from 0001 without gaps",
    "plugins/late/migrations/0002_b.sql: expected number 0001; numbers run from 0001 without gaps",
    "plugins/names/migrations/0001_Create.sql: the name must be NNNN_description.sql, in lower case",
    "plugins/names/migrations/notes.md: the name must be NNNN_description.sql, in lower case",
  ]);
});

test("migrations directories under node_modules and dist are skipped", () => {
  const root = repo({});
  write(root, {
    "node_modules/x/migrations/9_bad.sql": "SELECT 1;\n",
    "packages/core/dist/migrations/9_bad.sql": "SELECT 1;\n",
  });
  assert.deepEqual(checkMigrations(root, "main"), []);
});

test("a missing base ref is an error, not a pass", () => {
  const root = repo(shipped);
  assert.throws(() => checkMigrations(root, "no-such-ref"), /cannot find the base ref no-such-ref/);
});
