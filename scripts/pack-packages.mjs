import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { publicPackages } from "./check-packages.mjs";

// The npm packages of this repository as tarballs, for whoever needs them
// without a registry: the smoke test, a new plugin made from a clone, and an
// instance that tries one. Run `npm run build` first: a tarball holds dist/.

/** Packs every public package into `into` and returns its file name there by package name. */
export function packPackages(root, into) {
  mkdirSync(into, { recursive: true });
  const files = {};
  for (const path of publicPackages(root)) {
    const { name, version } = JSON.parse(readFileSync(join(root, path, "package.json"), "utf8"));
    execFileSync("npm", ["pack", "--silent", "--ignore-scripts", "--pack-destination", into], {
      cwd: join(root, path),
      stdio: ["ignore", "ignore", "inherit"],
    });
    files[name] = `${name.replace("@", "").replace("/", "-")}-${version}.tgz`;
  }
  return files;
}

/** `file:` specs for the tarballs of `packPackages`, seen from a package.json: `dir` is their folder. */
export function fileSpecs(files, dir) {
  return Object.fromEntries(Object.entries(files).map(([name, file]) => [name, `file:${join(dir, file)}`]));
}

/** A manifest whose Tansu packages, direct or not, come from `specs` instead of the registry. */
export function withSpecs(manifest, specs) {
  const out = { ...manifest };
  for (const field of ["dependencies", "devDependencies"]) {
    if (!manifest[field]) continue;
    out[field] = Object.fromEntries(Object.entries(manifest[field]).map(([name, spec]) => [name, specs[name] ?? spec]));
  }
  return { ...out, overrides: { ...manifest.overrides, ...specs } };
}
