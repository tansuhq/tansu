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

test("fails a plugin that reaches past the SDK boundary (rule 32)", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-plugins-"));
  const dir = join(root, "plugins", "greeting-provider");
  const copy = (from, to) =>
    cpSync(from, to, { recursive: true, filter: (path) => !path.includes("node_modules") && !path.includes("dist") });
  copy(provider, dir);
  assert.equal(run(root).status, 0, "the greeting provider passes");

  const imports = [
    ['import { createApi } from "@tansuhq/core";', "@tansuhq/core"],
    ['export { openDatabase } from "@tansuhq/adapter-node";', "@tansuhq/adapter-node"],
    ['const s = await import("@tansuhq/server/boot");', "@tansuhq/server/boot"],
    ['import other from "@tansuhq/plugin-greeting-consumer";', "@tansuhq/plugin-greeting-consumer"],
    ['import "../../greeting-consumer/src/index.ts";', "../../greeting-consumer/src/index.ts"],
    ['const x = require("@tansuhq/core/dist/src/index.js");', "@tansuhq/core/dist/src/index.js"],
  ];
  const source = join(dir, "src", "extra.ts");
  for (const [line, specifier] of imports) {
    writeFileSync(source, `${line}\n`);
    const result = run(root);
    assert.equal(result.status, 1, line);
    assert.match(result.stderr, new RegExp(`src/extra\\.ts:1: imports ${specifier.replace(/[./]/g, "\\$&")}`), line);
    assert.match(result.stderr, /rule 32/);
  }

  writeFileSync(
    source,
    [
      'import { definePlugin } from "@tansuhq/sdk";',
      'import { harness } from "@tansuhq/sdk/testing";',
      'import { kpi } from "@tansuhq/ui/spec";',
      'import { z } from "zod";',
      'import { helper } from "./helper.ts";',
      "// a comment that mentions @tansuhq/core is not an import",
    ].join("\n"),
  );
  assert.equal(run(root).status, 0, "allowed imports pass");
  writeFileSync(source, "\n");

  const pkgPath = join(dir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    const changed = structuredClone(pkg);
    changed[field] = { ...(changed[field] ?? {}), "@tansuhq/core": "0.0.0" };
    writeFileSync(pkgPath, JSON.stringify(changed));
    const result = run(root);
    assert.equal(result.status, 1, field);
    assert.match(result.stderr, new RegExp(`package\\.json: ${field} names @tansuhq/core`));
  }
  writeFileSync(pkgPath, JSON.stringify(pkg));
  assert.equal(run(root).status, 0);
});

test("fails a plugin that depends on another plugin in plugins/ (rule 32)", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-plugins-"));
  const copy = (from, to) =>
    cpSync(from, to, { recursive: true, filter: (path) => !path.includes("node_modules") && !path.includes("dist") });
  copy(provider, join(root, "plugins", "greeting-provider"));
  cpSync(fixture, join(root, "plugins", "savings-goals"), { recursive: true });
  // A name outside @tansuhq, so only the list of plugins in plugins/ can catch it.
  const pkgPath = join(root, "plugins", "greeting-provider", "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const otherName = "tansu-plugin-savings-goals";
  pkg.dependencies = { ...(pkg.dependencies ?? {}), [otherName]: "0.0.0" };
  writeFileSync(pkgPath, JSON.stringify(pkg));
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /dependencies names tansu-plugin-savings-goals/);
});
