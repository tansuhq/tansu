#!/usr/bin/env node
// The npm packages as an author meets them: packs each one, runs
// `create-tansu-plugin` from its tarball, then installs, builds, validates and
// tests the new plugin in an empty folder outside this repository, and runs it
// in this clone's server. Runs after `npm run build`; other dependencies come
// from the npm registry.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileSpecs, packPackages, withSpecs } from "./pack-packages.mjs";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const work = mkdtempSync(join(tmpdir(), "tansu-packages-"));
const run = (cwd, command, ...args) => {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
};
const INSTALL = ["install", "--ignore-scripts", "--no-audit", "--no-fund"];

try {
  // The packages are not on the registry, so they come from tarballs, also
  // where they depend on each other.
  const specs = fileSpecs(packPackages(root, work), work);

  const tool = join(work, "tool");
  mkdirSync(tool);
  const manifest = withSpecs({ private: true, dependencies: { "create-tansu-plugin": "" } }, specs);
  writeFileSync(join(tool, "package.json"), JSON.stringify(manifest));
  run(tool, "npm", ...INSTALL);
  const plugin = join(work, "reading-list");
  run(tool, join(tool, "node_modules", ".bin", "create-tansu-plugin"), plugin);

  const at = join(plugin, "package.json");
  writeFileSync(at, `${JSON.stringify(withSpecs(JSON.parse(readFileSync(at, "utf8")), specs), null, 2)}\n`);
  run(plugin, "npm", ...INSTALL);
  for (const script of ["build", "validate", "test"]) run(plugin, "npm", "run", script);
  // The same plugin in a running server, as an author tries it from a clone.
  run(root, "node", "scripts/try-plugin.mjs", plugin, "--check", "--port", "7179");
  console.log(
    "package smoke test: a new plugin builds, validates and passes its tests and runs against the packed packages",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
