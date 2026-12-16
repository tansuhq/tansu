#!/usr/bin/env node
// Rule 16 (docs/architecture/rules-registry.md): every standard plugin in
// plugins/ has a valid manifest and every file it references. Rule 19: it
// names no table but its own. Rule 20: for every contract it provides, a
// test imports @tansuhq/contracts/conformance and names the contract id. Rule
// 32: it reaches the core only through the SDK, the contracts and the UI kit. Runs the CLI's validator and the SDK's
// ownership check from source so `verify` needs no build; start it with
// `node --conditions=@tansuhq/source`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { main } from "../packages/cli/src/main.ts";
import { checkTableOwnership } from "../packages/sdk/src/testing/ownership.ts";

// What a plugin may take from this repository: the MIT packages plugin
// authors build on, with their subpaths. Anything else under @tansuhq is the
// core, an adapter, an app or another plugin.
const ALLOWED_SCOPED = /^@tansuhq\/(sdk|contracts|ui)(\/|$)/;
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;
const SOURCE = /\.[cm]?[jt]sx?$/;

const outside = (name, plugins, self) =>
  (name.startsWith("@tansuhq/") && !ALLOWED_SCOPED.test(name)) || (plugins.has(name) && name !== self);

const packageOf = (specifier) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

const root = resolve(process.argv[2] ?? join(import.meta.dirname, ".."));
const parent = join(root, "plugins");
const dirs = existsSync(parent)
  ? readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => relative(process.cwd(), join(parent, entry.name)) || ".")
      .sort()
  : [];

if (dirs.length === 0) console.log("plugins: none in plugins/ yet");
else {
  // --unbuilt: verify runs before the build that writes custom pages' modules.
  process.exitCode = main(["plugin", "validate", "--unbuilt", ...dirs]);
  // A plugin whose manifest failed has been reported; the ownership check needs a valid one.
  if (process.exitCode === 0)
    for (const dir of dirs)
      for (const { file, line, table, clause } of await checkTableOwnership(dir)) {
        console.error(`${dir}/${file}:${line}: ${clause} names ${table}, not a table of this plugin (rule 19)`);
        process.exitCode = 1;
      }
  if (process.exitCode === 0)
    for (const dir of dirs) {
      // Rule 12: a standard plugin runs wherever Tansu does.
      const { runtimes = [] } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).tansu;
      if (runtimes.length > 0 && !(runtimes.includes("node") && runtimes.includes("workerd"))) {
        console.error(`${dir}: a standard plugin declares runtimes ["node", "workerd"] (rule 12)`);
        process.exitCode = 1;
      }
    }
  if (process.exitCode === 0)
    for (const dir of dirs)
      for (const contractId of missingConformance(dir)) {
        console.error(`${dir}: provides ${contractId} but no test runs its conformance suite (rule 20)`);
        process.exitCode = 1;
      }
  if (process.exitCode === 0) {
    const plugins = new Set(dirs.map((dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name));
    for (const dir of dirs)
      for (const problem of boundaryViolations(dir, plugins)) {
        console.error(`${dir}/${problem} (rule 32, ADR 0027)`);
        process.exitCode = 1;
      }
  }
}

/** Imports and dependencies that cross the boundary, as `file:line: …` or `package.json: …`. */
function boundaryViolations(dir, plugins) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const problems = [];
  for (const field of ["dependencies", "devDependencies", "peerDependencies"])
    for (const name of Object.keys(pkg[field] ?? {}))
      if (outside(name, plugins, pkg.name)) problems.push(`package.json: ${field} names ${name}`);
  const root = resolve(dir);
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(
    (entry) =>
      entry.isFile() &&
      SOURCE.test(entry.name) &&
      !relative(root, entry.parentPath)
        .split(sep)
        .some((part) => part === "node_modules" || part === "dist"),
  );
  for (const entry of files) {
    const path = join(entry.parentPath, entry.name);
    const lines = readFileSync(path, "utf8").split("\n");
    lines.forEach((text, index) => {
      if (/^\s*(\/\/|\*)/.test(text)) return;
      for (const [, specifier] of text.matchAll(SPECIFIER)) {
        const escapes =
          specifier.startsWith(".") && !`${resolve(dirname(path), specifier)}${sep}`.startsWith(`${root}${sep}`);
        if (escapes || outside(packageOf(specifier), plugins, pkg.name))
          problems.push(`${relative(root, path).split(sep).join("/")}:${index + 1}: imports ${specifier}`);
      }
    });
  }
  return problems;
}

/** The provided contracts that no file under test/ checks with its conformance suite. */
function missingConformance(dir) {
  const { tansu } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const tests = join(dir, "test");
  const sources = existsSync(tests)
    ? readdirSync(tests, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name))
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
        .filter((source) => source.includes("@tansuhq/contracts/conformance"))
    : [];
  return (tansu.provides ?? []).filter(
    (contractId) => !sources.some((source) => source.includes(`"${contractId}"`) || source.includes(`'${contractId}'`)),
  );
}
