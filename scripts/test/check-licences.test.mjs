import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkLicences, licenceFileKind, spdxAllows } from "../check-licences.mjs";

const MIT_TEXT =
  "MIT License\n\nCopyright (c) 2026 Someone\n\nPermission is hereby granted, free of charge, to any person ...\n";
const AGPL_TEXT =
  "                    GNU AFFERO GENERAL PUBLIC LICENSE\n                       Version 3, 19 November 2007\n";

// Builds a repository on disk: a root package.json with workspaces, the
// workspaces' package.json and LICENSE files, and a lockfile whose entries
// carry the dependencies' licences, as npm writes them.
function repo({ workspaces, lock = {}, rootLicence = AGPL_TEXT }) {
  const root = mkdtempSync(join(tmpdir(), "tansu-licences-"));
  const write = (rel, content) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
  };
  write("package.json", {
    name: "root",
    private: true,
    license: "AGPL-3.0-only",
    workspaces: ["apps/*", "packages/*"],
  });
  if (rootLicence) write("LICENSE", rootLicence);
  const packages = { "": { name: "root" } };
  for (const ws of workspaces) {
    const manifest = { name: ws.name, version: "0.0.0", license: ws.license, dependencies: ws.dependencies ?? {} };
    write(`${ws.path}/package.json`, manifest);
    if (ws.licenceFile) write(`${ws.path}/LICENSE`, ws.licenceFile);
    packages[ws.path] = { name: ws.name, license: ws.license, dependencies: ws.dependencies ?? {} };
    packages[`node_modules/${ws.name}`] = { resolved: ws.path, link: true };
  }
  Object.assign(packages, lock);
  write("package-lock.json", { name: "root", lockfileVersion: 3, packages });
  return root;
}

const mitPackage = (extra = {}) => ({
  path: "packages/sdk",
  name: "@tansuhq/sdk",
  license: "MIT",
  licenceFile: MIT_TEXT,
  ...extra,
});
const agplApp = (extra = {}) => ({ path: "apps/server", name: "server", license: "AGPL-3.0-only", ...extra });

test("SPDX expressions: OR needs one allowed side, AND needs both, WITH keeps the base licence", () => {
  const allowed = new Set(["MIT", "Apache-2.0"]);
  assert.equal(spdxAllows("MIT", allowed), true);
  assert.equal(spdxAllows("GPL-3.0-only", allowed), false);
  assert.equal(spdxAllows("MIT OR GPL-3.0-only", allowed), true);
  assert.equal(spdxAllows("MIT AND GPL-3.0-only", allowed), false);
  assert.equal(spdxAllows("(MIT OR GPL-3.0-only) AND Apache-2.0", allowed), true);
  assert.equal(spdxAllows("Apache-2.0 WITH LLVM-exception", allowed), true);
  assert.equal(spdxAllows("(MIT", allowed), false);
  assert.equal(spdxAllows("MIT OR", allowed), false);
  assert.equal(spdxAllows("", allowed), false);
  assert.equal(spdxAllows(undefined, allowed), false);
});

test("LICENSE files are recognised as MIT or AGPL-3.0, anything else is unknown", () => {
  assert.equal(licenceFileKind(MIT_TEXT), "MIT");
  assert.equal(licenceFileKind(AGPL_TEXT), "AGPL-3.0");
  assert.equal(licenceFileKind("All rights reserved."), "unknown");
});

test("a clean repository passes, with a permissive dependency in an AGPL package", () => {
  const root = repo({
    workspaces: [mitPackage({ dependencies: { zod: "4.0.0" } }), agplApp({ dependencies: { hono: "5.0.0" } })],
    lock: {
      "node_modules/zod": { version: "4.0.0", license: "MIT" },
      "node_modules/hono": { version: "5.0.0", license: "MIT", dependencies: { tslib: "2.0.0" } },
      "node_modules/tslib": { version: "2.0.0", license: "0BSD" },
    },
  });
  assert.deepEqual(checkLicences(root), []);
});

test("an AGPL package may take copyleft dependencies that are AGPL-compatible", () => {
  const root = repo({
    workspaces: [agplApp({ dependencies: { gpl: "1.0.0", mpl: "1.0.0" } })],
    lock: {
      "node_modules/gpl": { version: "1.0.0", license: "GPL-3.0-or-later" },
      "node_modules/mpl": { version: "1.0.0", license: "MPL-2.0" },
    },
  });
  assert.deepEqual(checkLicences(root), []);
});

test("a license field that does not match the LICENSE file fails", () => {
  const root = repo({ workspaces: [mitPackage({ license: "AGPL-3.0-only" })] });
  assert.deepEqual(checkLicences(root), [
    "packages/sdk: package.json says AGPL-3.0-only but packages/sdk/LICENSE is MIT",
  ]);
});

test("an MIT package without its own LICENSE file fails; an AGPL one inherits the root's", () => {
  const root = repo({ workspaces: [mitPackage({ licenceFile: undefined }), agplApp()] });
  assert.deepEqual(checkLicences(root), [
    "packages/sdk: package.json says MIT but packages/sdk has no LICENSE file and the root LICENSE is AGPL-3.0",
  ]);
});

test("a package licence other than MIT or AGPL-3.0-only fails (ADR 0014)", () => {
  const root = repo({ workspaces: [agplApp({ license: "GPL-3.0-only" })] });
  assert.deepEqual(checkLicences(root), [
    "apps/server: licence GPL-3.0-only is neither MIT nor AGPL-3.0-only (ADR 0014)",
  ]);
});

test("a GPL dependency in an MIT package fails, even when it arrives transitively", () => {
  const root = repo({
    workspaces: [mitPackage({ dependencies: { wrapper: "1.0.0" } })],
    lock: {
      "node_modules/wrapper": { version: "1.0.0", license: "MIT", dependencies: { gpl: "1.0.0" } },
      "node_modules/gpl": { version: "1.0.0", license: "GPL-3.0-only" },
    },
  });
  assert.deepEqual(checkLicences(root), [
    "packages/sdk: dependency gpl@1.0.0 (via wrapper) is GPL-3.0-only, not allowed in an MIT package",
  ]);
});

test("a dependency with no licence fails, in any package", () => {
  const root = repo({
    workspaces: [agplApp({ dependencies: { mystery: "1.0.0", private: "1.0.0" } })],
    lock: {
      "node_modules/mystery": { version: "1.0.0" },
      "node_modules/private": { version: "1.0.0", license: "UNLICENSED" },
    },
  });
  assert.deepEqual(checkLicences(root), [
    "apps/server: dependency mystery@1.0.0 has no licence, not allowed in an AGPL-3.0-only package",
    "apps/server: dependency private@1.0.0 is UNLICENSED, not allowed in an AGPL-3.0-only package",
  ]);
});

test("an AGPL workspace cannot enter an MIT package", () => {
  const root = repo({
    workspaces: [mitPackage({ dependencies: { server: "0.0.0" } }), agplApp()],
  });
  assert.deepEqual(checkLicences(root), [
    "packages/sdk: dependency server@0.0.0 is AGPL-3.0-only, not allowed in an MIT package",
  ]);
});

test("nested copies resolve the way Node does, closest node_modules first", () => {
  const root = repo({
    workspaces: [mitPackage({ dependencies: { a: "1.0.0", b: "1.0.0" } })],
    lock: {
      "node_modules/a": { version: "1.0.0", license: "MIT", dependencies: { b: "2.0.0" } },
      "node_modules/a/node_modules/b": { version: "2.0.0", license: "GPL-2.0-only" },
      "node_modules/b": { version: "1.0.0", license: "ISC" },
    },
  });
  assert.deepEqual(checkLicences(root), [
    "packages/sdk: dependency b@2.0.0 (via a) is GPL-2.0-only, not allowed in an MIT package",
  ]);
});

test("dev dependencies are not checked; a missing optional dependency is skipped, a missing required one fails", () => {
  const root = repo({
    workspaces: [mitPackage({ dependencies: { a: "1.0.0", gone: "1.0.0" } })],
    lock: {
      "node_modules/a": {
        version: "1.0.0",
        license: "MIT",
        optionalDependencies: { "native-linux": "1.0.0" },
        devDependencies: { gpl: "1.0.0" },
      },
      "node_modules/gpl": { version: "1.0.0", license: "GPL-3.0-only", dev: true },
    },
  });
  assert.deepEqual(checkLicences(root), ["packages/sdk: dependency gone is not in package-lock.json"]);
});
