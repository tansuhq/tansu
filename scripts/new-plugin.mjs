#!/usr/bin/env node
// A new plugin from this clone, without the npm registry: what
// `npm create tansu-plugin` writes, with the Tansu packages packed from here
// into .tansu-packages/ beside it. Run `npm run build` first. On a plugin
// made this way, --refresh packs them again after the clone has moved on.
// Usage: npm run new-plugin -- <dir> [--id <plugin-id>]
//        npm run new-plugin -- --refresh <dir>
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileSpecs, packPackages, withSpecs } from "./pack-packages.mjs";

export const PACKAGES_DIR = ".tansu-packages";

/** Points the plugin in `dir` at tarballs of the packages of the clone at `root`. */
export function usePackedPackages(root, dir, pack = packPackages) {
  const into = join(dir, PACKAGES_DIR);
  const at = join(dir, "package.json");
  const manifest = JSON.parse(readFileSync(at, "utf8"));
  rmSync(into, { recursive: true, force: true });
  // npm would refuse a repacked tarball for not matching the lockfile's checksum.
  rmSync(join(dir, "package-lock.json"), { force: true });
  rmSync(join(dir, "node_modules"), { recursive: true, force: true });
  const files = pack(root, into);
  delete files["create-tansu-plugin"];
  writeFileSync(at, `${JSON.stringify(withSpecs(manifest, fileSpecs(files, PACKAGES_DIR)), null, 2)}\n`);
}

function main(argv) {
  const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
  // npm runs a script from the repository's root; a relative path is the caller's.
  const from = process.env.INIT_CWD ?? process.cwd();
  const refresh = argv.includes("--refresh");
  const [dir, ...rest] = argv.filter((arg) => arg !== "--refresh");
  if (!dir || dir.startsWith("--") || (refresh && rest.length > 0)) {
    console.error(
      "usage: npm run new-plugin -- <dir> [--id <plugin-id>]\n       npm run new-plugin -- --refresh <dir>",
    );
    return 2;
  }
  const target = resolve(from, dir);
  const create = join(root, "packages/create-tansu-plugin/dist/src/bin.js");
  if (!existsSync(create)) {
    console.error("new-plugin: run `npm ci --ignore-scripts` and `npm run build` in this clone first");
    return 1;
  }
  if (!refresh) {
    const made = spawnSync(process.execPath, [create, target, ...rest], { stdio: ["ignore", "ignore", "inherit"] });
    if (made.status !== 0) return made.status ?? 1;
  } else if (!existsSync(join(target, "package.json"))) {
    console.error(`new-plugin: no package.json in ${target}`);
    return 1;
  }
  usePackedPackages(root, target);
  console.log(`${refresh ? "Refreshed the Tansu packages of" : "Created"} ${target}`);
  console.log("Next, there: npm install, npm test, npm run build, npm run validate. AGENTS.md says how to go on.");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));
