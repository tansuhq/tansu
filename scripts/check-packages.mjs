#!/usr/bin/env node
// What npm would receive (rule 35, docs/architecture/rules-registry.md).
// Runs after `npm run build`, on every package under packages/ that is not
// private: `npm pack --dry-run` lists the files, and each package must hold
// its entry points, a README and a licence, say where it comes from, and
// leave its sources and tests out. Nothing is published.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const REPOSITORY = "git+https://github.com/tansuhq/tansu.git";
// Resolved inside this repository only (rule 12's checks, tests): it points
// at src/, which is not shipped, and nobody else sets the condition.
const SOURCE_CONDITION = "@tansuhq/source";
// What `npm create tansu-plugin` copies is sources and tests by nature.
const TEMPLATE = "template/";

/** The directories under packages/ that are published. */
export function publicPackages(root) {
  return readdirSync(join(root, "packages"))
    .sort()
    .map((name) => `packages/${name}`)
    .filter((path) => !JSON.parse(readFileSync(join(root, path, "package.json"), "utf8")).private);
}

/** Every file `exports` can resolve to, but for the source condition. */
function targets(entry) {
  if (typeof entry === "string") return [entry];
  return Object.entries(entry ?? {}).flatMap(([key, value]) => (key === SOURCE_CONDITION ? [] : targets(value)));
}

/** What is wrong with a package made of `files`, given its manifest and its directory. */
export function packageProblems(directory, manifest, files, privateNames = new Set()) {
  const problems = [];
  const shipped = new Set(files);
  const entries = [...targets(manifest.exports), ...Object.values(manifest.bin ?? {})];
  if (entries.length === 0) problems.push("has no entry point");
  for (const entry of new Set(entries))
    if (!shipped.has(entry.replace(/^\.\//, ""))) problems.push(`the entry point ${entry} is not in the package`);
  for (const file of files) {
    if (file.startsWith(TEMPLATE)) {
      if (/(^|\/)(node_modules|dist)\//.test(file)) problems.push(`ships ${file}, which a build left behind`);
    } else if (/(^|\/)tests?\//.test(file) || /\.(test|spec)\./.test(file)) problems.push(`ships the test ${file}`);
    else if (/\.[cm]?tsx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file)) problems.push(`ships the source ${file}`);
    else if (file.endsWith(".tsbuildinfo")) problems.push(`ships ${file}, which a build left behind`);
  }
  for (const file of ["README.md", "LICENSE"]) if (!shipped.has(file)) problems.push(`has no ${file}`);
  if (!manifest.description) problems.push("has no description");
  if (manifest.publishConfig?.access !== "public") problems.push('publishConfig.access is not "public"');
  // npm's trusted publishing refuses a package whose repository is not the one that publishes it.
  if (manifest.repository?.url !== REPOSITORY || manifest.repository?.directory !== directory)
    problems.push(`repository is not ${REPOSITORY} with directory ${directory}`);
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"])
    for (const name of Object.keys(manifest[field] ?? {}))
      if (privateNames.has(name)) problems.push(`depends on ${name}, which is not published`);
  return problems.map((problem) => `${directory}: ${problem}`);
}

/** The paths `npm pack` would put in the package at `path`. */
export function packedFiles(path) {
  const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: path,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const parsed = JSON.parse(out);
  const [pack] = Array.isArray(parsed) ? parsed : Object.values(parsed);
  return pack.files.map((file) => file.path);
}

export function checkPackages(root) {
  const manifest = (path) => JSON.parse(readFileSync(join(root, path, "package.json"), "utf8"));
  const published = publicPackages(root);
  const privateNames = new Set(
    readdirSync(join(root, "packages"))
      .map((name) => manifest(`packages/${name}`))
      .filter((pkg) => pkg.private)
      .map((pkg) => pkg.name),
  );
  return published.flatMap((path) =>
    packageProblems(path, manifest(path), packedFiles(join(root, path)), privateNames),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
  const problems = checkPackages(root);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(`package check: ${problems.length} problem(s); was npm run build run first?`);
    process.exit(1);
  }
  console.log(`package check: ${publicPackages(root).join(", ")} are ready to publish`);
}
