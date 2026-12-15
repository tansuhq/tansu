#!/usr/bin/env node
// Licence check (rule 15, docs/architecture/rules-registry.md; ADR 0014).
// 1. Every workspace is MIT or AGPL-3.0-only, and its `license` field matches
//    its LICENSE file. An MIT package carries its own; an AGPL package may
//    rely on the root LICENSE.
// 2. Every dependency that enters a workspace (its `dependencies`, optional
//    and peer dependencies, transitively, as package-lock.json resolves
//    them) has a licence that fits: permissive only in an MIT package,
//    AGPL-compatible in an AGPL one. A missing or unknown licence fails.
//    Dev dependencies do not ship and are not checked.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// SPDX ids, exact. An id not listed here fails until someone adds it on
// purpose, with the reason in the PR.
const PERMISSIVE = new Set([
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MIT-0",
  "Unlicense",
  "Zlib",
]);
// Copyleft licences that can be combined into an AGPL-3.0 work.
const AGPL_COMPATIBLE = new Set([
  ...PERMISSIVE,
  "AGPL-3.0-only",
  "AGPL-3.0-or-later",
  "GPL-2.0-or-later",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "LGPL-2.1-or-later",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
  "MPL-2.0",
]);
const ALLOWED_IN = { MIT: PERMISSIVE, "AGPL-3.0-only": AGPL_COMPATIBLE };
const FILE_KIND = { MIT: "MIT", "AGPL-3.0-only": "AGPL-3.0" };

// Evaluates an SPDX expression: OR needs one allowed side, AND needs both,
// WITH adds an exception to its base licence and so is judged by the base.
// A malformed expression is not allowed.
export function spdxAllows(expression, allowed) {
  if (typeof expression !== "string") return false;
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  const fail = () => {
    throw new Error("malformed");
  };
  const atom = () => {
    const token = tokens[at++];
    if (token === "(") {
      const value = or();
      if (tokens[at++] !== ")") fail();
      return value;
    }
    if (token === undefined || token === ")" || ["AND", "OR", "WITH"].includes(token)) fail();
    if (tokens[at] === "WITH") {
      at++;
      if (tokens[at++] === undefined) fail();
    }
    return allowed.has(token);
  };
  const and = () => {
    let value = atom();
    while (tokens[at] === "AND") {
      at++;
      value = atom() && value;
    }
    return value;
  };
  const or = () => {
    let value = and();
    while (tokens[at] === "OR") {
      at++;
      value = and() || value;
    }
    return value;
  };
  try {
    const value = or();
    return at === tokens.length && value;
  } catch {
    return false;
  }
}

export function licenceFileKind(text) {
  if (/Permission is hereby granted, free of charge/.test(text)) return "MIT";
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/.test(text) && /Version 3/.test(text)) return "AGPL-3.0";
  return "unknown";
}

function expandWorkspaces(root, patterns) {
  return patterns
    .flatMap((pattern) => {
      if (!pattern.endsWith("/*")) return [pattern];
      const parent = pattern.slice(0, -2);
      if (!existsSync(join(root, parent))) return [];
      return readdirSync(join(root, parent), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(root, parent, entry.name, "package.json")))
        .map((entry) => `${parent}/${entry.name}`);
    })
    .sort();
}

// Finds the lockfile entry Node would load for `name` required from the
// package at `from`: the closest node_modules first, then each ancestor's.
function resolveEntry(packages, from, name) {
  let base = from;
  for (;;) {
    const key = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (packages[key]) return packages[key].link ? packages[key].resolved : key;
    if (!base) return null;
    const cut = base.lastIndexOf("/node_modules/");
    base = cut >= 0 ? base.slice(0, cut) : "";
  }
}

const shippedDependencies = (entry) => [
  ...Object.keys(entry.dependencies ?? {}).map((name) => ({ name, optional: false })),
  ...Object.keys(entry.optionalDependencies ?? {}).map((name) => ({ name, optional: true })),
  ...Object.keys(entry.peerDependencies ?? {}).map((name) => ({
    name,
    optional: entry.peerDependenciesMeta?.[name]?.optional === true,
  })),
];

function dependencyProblems(packages, workspace, licence) {
  const problems = [];
  const allowed = ALLOWED_IN[licence];
  const seen = new Set([workspace]);
  const queue = [{ key: workspace, via: [] }];
  while (queue.length) {
    const { key, via } = queue.shift();
    for (const { name, optional } of shippedDependencies(packages[key] ?? {})) {
      const found = resolveEntry(packages, key, name);
      if (!found) {
        if (!optional) problems.push(`${workspace}: dependency ${name} is not in package-lock.json`);
        continue;
      }
      if (seen.has(found)) continue;
      seen.add(found);
      const entry = packages[found];
      const label = `${entry.name ?? name}@${entry.version ?? "0.0.0"}${via.length ? ` (via ${via.join(" > ")})` : ""}`;
      if (!spdxAllows(entry.license, allowed)) {
        const what = entry.license === undefined ? "has no licence" : `is ${entry.license}`;
        problems.push(`${workspace}: dependency ${label} ${what}, not allowed in an ${licence} package`);
      }
      queue.push({ key: found, via: [...via, entry.name ?? name] });
    }
  }
  return problems;
}

export function checkLicences(root) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const { packages } = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const rootLicencePath = join(root, "LICENSE");
  const rootKind = existsSync(rootLicencePath) ? licenceFileKind(readFileSync(rootLicencePath, "utf8")) : null;
  const problems = [];
  for (const workspace of expandWorkspaces(root, manifest.workspaces ?? [])) {
    const { license } = JSON.parse(readFileSync(join(root, workspace, "package.json"), "utf8"));
    if (!(license in ALLOWED_IN)) {
      problems.push(`${workspace}: licence ${license} is neither MIT nor AGPL-3.0-only (ADR 0014)`);
      continue;
    }
    const ownPath = join(root, workspace, "LICENSE");
    if (existsSync(ownPath)) {
      const kind = licenceFileKind(readFileSync(ownPath, "utf8"));
      if (kind !== FILE_KIND[license])
        problems.push(`${workspace}: package.json says ${license} but ${workspace}/LICENSE is ${kind}`);
    } else if (license === "MIT" || rootKind !== FILE_KIND[license]) {
      problems.push(
        `${workspace}: package.json says ${license} but ${workspace} has no LICENSE file and the root LICENSE is ${rootKind ?? "missing"}`,
      );
    }
    problems.push(...dependencyProblems(packages, workspace, license));
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(dirname(new URL(import.meta.url).pathname), ".."));
  const problems = checkLicences(root);
  if (problems.length) {
    console.error(problems.join("\n"));
    console.error(`licence check: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log("licence check: every workspace and the dependencies it ships fit ADR 0014");
}
