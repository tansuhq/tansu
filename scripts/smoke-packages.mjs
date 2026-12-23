#!/usr/bin/env node
// The npm packages as an author meets them: packs each one, runs
// `create-tansu-plugin` from its tarball, then installs, builds, validates and
// tests the new plugin in an empty folder outside this repository. Runs after
// `npm run build`; other dependencies come from the npm registry.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { publicPackages } from "./check-packages.mjs";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const work = mkdtempSync(join(tmpdir(), "tansu-packages-"));
const run = (cwd, command, ...args) => {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
};
const INSTALL = ["install", "--ignore-scripts", "--no-audit", "--no-fund"];

try {
  // Name to file: spec, for each package. They are not on the registry, so
  // `overrides` also points the packages' dependencies on each other here.
  const tarballs = {};
  for (const path of publicPackages(root)) {
    const { name, version } = JSON.parse(readFileSync(join(root, path, "package.json"), "utf8"));
    run(join(root, path), "npm", "pack", "--silent", "--ignore-scripts", "--pack-destination", work);
    tarballs[name] = `file:${join(work, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`)}`;
  }
  const useTarballs = (manifest) => {
    for (const field of ["dependencies", "devDependencies"])
      for (const name of Object.keys(manifest[field] ?? {})) if (tarballs[name]) manifest[field][name] = tarballs[name];
    return { ...manifest, overrides: tarballs };
  };

  const tool = join(work, "tool");
  mkdirSync(tool);
  const manifest = useTarballs({ private: true, dependencies: { "create-tansu-plugin": "" } });
  writeFileSync(join(tool, "package.json"), JSON.stringify(manifest));
  run(tool, "npm", ...INSTALL);
  const plugin = join(work, "reading-list");
  run(tool, join(tool, "node_modules", ".bin", "create-tansu-plugin"), plugin);

  const at = join(plugin, "package.json");
  writeFileSync(at, `${JSON.stringify(useTarballs(JSON.parse(readFileSync(at, "utf8"))), null, 2)}\n`);
  run(plugin, "npm", ...INSTALL);
  for (const script of ["build", "validate", "test"]) run(plugin, "npm", "run", script);
  console.log("package smoke test: a new plugin builds, validates and passes its tests against the packed packages");
} finally {
  rmSync(work, { recursive: true, force: true });
}
