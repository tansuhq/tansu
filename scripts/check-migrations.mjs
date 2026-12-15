#!/usr/bin/env node
// Migration hygiene (rule 13, docs/architecture/rules-registry.md; ADR 0006).
// 1. Every file in a `migrations/` directory is `NNNN_description.sql`, and
//    each directory is numbered from 0001 without gaps.
// 2. No migration that exists at the merge base with the base ref (main)
//    has changed, been renamed or been deleted, in commits or in the
//    working tree. The core also refuses to boot on a changed checksum; this
//    catches it before merge.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "dist-types", "coverage"]);
const NAME = /^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;
const isMigration = (path) => /(^|\/)migrations\/[^/]+$/.test(path);

function migrationDirs(root) {
  const dirs = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.name === "migrations") dirs.push(full);
      visit(full);
    }
  };
  visit(root);
  return dirs;
}

function sequenceProblems(root) {
  const problems = [];
  for (const dir of migrationDirs(root)) {
    const files = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
    let expected = 1;
    for (const file of files) {
      const rel = relative(root, join(dir, file)).split(sep).join("/");
      const match = NAME.exec(file);
      if (!match) {
        problems.push(`${rel}: the name must be NNNN_description.sql, in lower case`);
        continue;
      }
      const want = String(expected).padStart(4, "0");
      if (match[1] !== want) problems.push(`${rel}: expected number ${want}; numbers run from 0001 without gaps`);
      expected++;
    }
  }
  return problems;
}

function shippedProblems(root, baseRef) {
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let base;
  try {
    base = git("merge-base", "HEAD", baseRef).toString().trim();
  } catch {
    throw new Error(`check-migrations: cannot find the base ref ${baseRef}; fetch it first (git fetch origin main)`);
  }
  const shipped = git("ls-tree", "-r", "--name-only", base).toString().split("\n").filter(isMigration);
  const problems = [];
  for (const path of shipped) {
    const full = join(root, path);
    if (!existsSync(full)) {
      problems.push(`${path}: deleted or renamed since ${baseRef}; a shipped migration never changes (rule 13)`);
      continue;
    }
    if (!git("show", `${base}:${path}`).equals(readFileSync(full)))
      problems.push(`${path}: changed since ${baseRef}; a shipped migration never changes (rule 13)`);
  }
  return problems;
}

export function checkMigrations(root, baseRef = "origin/main") {
  const shipped = shippedProblems(root, baseRef);
  return [...shipped, ...sequenceProblems(root)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(join(dirname(new URL(import.meta.url).pathname), ".."));
  const baseRef = process.argv[2] ?? process.env.TANSU_MIGRATIONS_BASE ?? "origin/main";
  const problems = checkMigrations(root, baseRef);
  if (problems.length) {
    console.error(problems.join("\n"));
    console.error(`migrations check: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log(`migrations check: ${migrationDirs(root).length} migrations directories, none changed since ${baseRef}`);
}
