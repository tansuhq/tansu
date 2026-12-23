#!/usr/bin/env node
// One version for Tansu and every npm package (docs/process.md, "Versions").
//   node scripts/set-version.mjs 1.0.0    writes it everywhere it appears
//   node scripts/set-version.mjs --check  fails when a place is out of step
// "Everywhere" is: each workspace's `version`, the exact versions they depend
// on each other with, `engines.tansu` and `tansu.ui.sdk` of the plugins and
// themes in this repository, @tansuhq/ui's VERSION, and package-lock.json.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// major.minor.patch with an optional prerelease; build metadata would be
// dropped by npm, so it is refused.
const NUMBER = "(?:0|[1-9]\\d*)";
const IDENTIFIER = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${IDENTIFIER}(?:\\.${IDENTIFIER})*)?$`);
const UI_INDEX = "packages/ui/src/index.ts";
const UI_VERSION = /^export const VERSION = "[^"]*";$/m;
const DEPENDENCIES = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

const read = (root, path) => readFileSync(join(root, path), "utf8");
const readJson = (root, path) => JSON.parse(read(root, path));

/** The workspace directories the root package.json lists, relative to `root`. */
export function workspaces(root) {
  return readJson(root, "package.json").workspaces.flatMap((pattern) => {
    const parent = pattern.replace(/\/\*$/, "");
    return readdirSync(join(root, parent))
      .map((name) => `${parent}/${name}`)
      .filter((path) => existsSync(join(root, path, "package.json")))
      .sort();
  });
}

/** Puts `version` into one manifest, or into its entry in the lockfile. */
function apply(manifest, version, names) {
  manifest.version = version;
  for (const field of DEPENDENCIES)
    for (const name of Object.keys(manifest[field] ?? {})) if (names.has(name)) manifest[field][name] = version;
  if (manifest.engines?.tansu) manifest.engines.tansu = `^${version}`;
  if (manifest.tansu?.ui?.sdk) manifest.tansu.ui.sdk = `^${version}`;
}

/** The files that must change for the repository to be at `version`, as path to new text. */
export function changesFor(root, version) {
  if (!VERSION.test(version)) throw new Error(`${version} is not a version such as 1.2.3 or 1.2.3-rc.1`);
  const changes = new Map();
  const json = (path, edit) => {
    const before = readJson(root, path);
    const after = structuredClone(before);
    edit(after);
    if (JSON.stringify(after) !== JSON.stringify(before)) changes.set(path, `${JSON.stringify(after, null, 2)}\n`);
  };
  const paths = workspaces(root);
  const names = new Set(paths.map((path) => readJson(root, `${path}/package.json`).name));
  for (const path of paths) json(`${path}/package.json`, (manifest) => apply(manifest, version, names));
  json("package-lock.json", ({ packages }) => {
    for (const path of paths) {
      if (!packages[path]) throw new Error(`package-lock.json has no entry for ${path}: run npm install first`);
      apply(packages[path], version, names);
    }
  });
  const index = read(root, UI_INDEX);
  if (!UI_VERSION.test(index)) throw new Error(`${UI_INDEX} no longer has the line that sets VERSION`);
  const updated = index.replace(UI_VERSION, `export const VERSION = "${version}";`);
  if (updated !== index) changes.set(UI_INDEX, updated);
  return changes;
}

/** Writes `version` everywhere and returns the paths that changed. */
export function setVersion(root, version) {
  const changes = changesFor(root, version);
  for (const [path, text] of changes) writeFileSync(join(root, path), text);
  return [...changes.keys()];
}

/** The version the server reports, which the rest must match. */
export const currentVersion = (root) => readJson(root, "packages/core/package.json").version;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
  const [argument, ...extra] = process.argv.slice(2);
  if (!argument || extra.length > 0) {
    console.error("usage: node scripts/set-version.mjs <version> | --check");
    process.exit(2);
  }
  if (argument === "--check") {
    const version = currentVersion(root);
    const behind = [...changesFor(root, version).keys()];
    if (behind.length > 0) {
      console.error(behind.map((path) => `${path}: not at ${version}, the version of packages/core`).join("\n"));
      console.error(`version check: ${behind.length} file(s) out of step; node scripts/set-version.mjs ${version}`);
      process.exit(1);
    }
    console.log(`version check: every package is at ${version}`);
  } else {
    const changed = setVersion(root, argument);
    console.log(changed.length > 0 ? changed.join("\n") : `already at ${argument}`);
  }
}
