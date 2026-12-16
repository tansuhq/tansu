import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = join(import.meta.dirname, "..", "check-plugins.mjs");
const fixture = join(import.meta.dirname, "..", "..", "packages", "cli", "test", "fixtures", "savings-goals");
const provider = join(import.meta.dirname, "..", "..", "plugins", "greeting-provider");

const run = (root) => spawnSync(process.execPath, ["--conditions=@tansuhq/source", script, root], { encoding: "utf8" });

test("passes when plugins/ is empty or missing", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-plugins-"));
  assert.equal(run(root).status, 0);
  mkdirSync(join(root, "plugins"));
  assert.equal(run(root).status, 0);
});

test("passes a valid plugin and fails an invalid one, naming the field", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-plugins-"));
  cpSync(fixture, join(root, "plugins", "savings-goals"), { recursive: true });
  assert.equal(run(root).status, 0);

  const pkgPath = join(root, "plugins", "savings-goals", "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  pkg.tansu.runtimes = ["deno"];
  writeFileSync(pkgPath, JSON.stringify(pkg));
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tansu\.runtimes\[0\]/);
});

test("fails a directory in plugins/ that is not a plugin", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-plugins-"));
  mkdirSync(join(root, "plugins", "stray"), { recursive: true });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /package\.json: missing/);
});

test("fails a plugin that names another plugin's table (rule 19)", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-plugins-"));
  const dir = join(root, "plugins", "savings-goals");
  cpSync(fixture, dir, { recursive: true });
  writeFileSync(
    join(dir, "migrations", "0002_copy_balances.sql"),
    "INSERT INTO savings_goals_goals (id) SELECT id FROM expenses_items;\n",
  );
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /0002_copy_balances\.sql:1: FROM names expenses_items/);
});

test("fails a provider whose tests do not run the contract's conformance suite (rule 20)", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-plugins-"));
  const dir = join(root, "plugins", "greeting-provider");
  cpSync(provider, dir, {
    recursive: true,
    filter: (path) => !path.includes("node_modules") && !path.includes("dist"),
  });
  assert.equal(run(root).status, 0);

  writeFileSync(join(dir, "test", "provider.test.ts"), "// no conformance here\n");
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /provides greeting@1 but no test runs its conformance suite/);
});

test("fails a standard plugin that does not run on both runtimes (rule 12)", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-plugins-"));
  const dir = join(root, "plugins", "savings-goals");
  cpSync(fixture, dir, { recursive: true });
  const pkgPath = join(dir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  pkg.tansu.runtimes = ["node"];
  writeFileSync(pkgPath, JSON.stringify(pkg));
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /declares runtimes \["node", "workerd"\]/);
});
