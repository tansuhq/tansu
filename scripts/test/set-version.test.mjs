import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { changesFor, currentVersion, setVersion } from "../set-version.mjs";

// A repository on disk: two packages that depend on each other, one plugin
// with a custom page, the lockfile and @tansuhq/ui's VERSION.
function repo() {
  const root = mkdtempSync(join(tmpdir(), "tansu-version-"));
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
  };
  const manifests = {
    "packages/core": {
      name: "@tansuhq/core",
      version: "0.0.0",
      dependencies: { "@tansuhq/ui": "0.0.0", zod: "4.6.7" },
    },
    "packages/ui": { name: "@tansuhq/ui", version: "0.0.0", peerDependencies: { react: "^19.3.0" } },
    "plugins/csv": {
      name: "@tansuhq/plugin-csv",
      version: "0.0.0",
      engines: { tansu: "^0.0.0" },
      devDependencies: { "@tansuhq/ui": "0.0.0" },
    },
  };
  write("package.json", { name: "root", workspaces: ["packages/*", "plugins/*"], engines: { node: ">=26" } });
  const packages = { "": { name: "root" }, "node_modules/zod": { version: "4.6.7" } };
  for (const [path, manifest] of Object.entries(manifests)) {
    write(
      `${path}/package.json`,
      path === "plugins/csv" ? { ...manifest, tansu: { ui: { sdk: "^0.0.0" } } } : manifest,
    );
    packages[path] = manifest;
  }
  write("package-lock.json", { lockfileVersion: 3, packages });
  write("packages/ui/src/index.ts", 'export const A = 1;\nexport const VERSION = "0.0.0";\n');
  return { root, write, json: (path) => JSON.parse(readFileSync(join(root, path), "utf8")) };
}

test("one command moves every package, their ranges, the kit's VERSION and the lockfile", () => {
  const { root, json } = repo();
  const changed = setVersion(root, "1.0.0-rc.1");
  assert.deepEqual(changed.sort(), [
    "package-lock.json",
    "packages/core/package.json",
    "packages/ui/package.json",
    "packages/ui/src/index.ts",
    "plugins/csv/package.json",
  ]);
  const core = json("packages/core/package.json");
  assert.equal(core.version, "1.0.0-rc.1");
  assert.deepEqual(core.dependencies, { "@tansuhq/ui": "1.0.0-rc.1", zod: "4.6.7" });
  assert.deepEqual(json("packages/ui/package.json").peerDependencies, { react: "^19.3.0" });
  const plugin = json("plugins/csv/package.json");
  assert.equal(plugin.engines.tansu, "^1.0.0-rc.1");
  assert.equal(plugin.tansu.ui.sdk, "^1.0.0-rc.1");
  const { packages } = json("package-lock.json");
  assert.equal(packages["plugins/csv"].devDependencies["@tansuhq/ui"], "1.0.0-rc.1");
  assert.equal(packages["node_modules/zod"].version, "4.6.7");
  assert.equal(json("package.json").engines.node, ">=26");
  assert.match(
    readFileSync(join(root, "packages/ui/src/index.ts"), "utf8"),
    /A = 1;\nexport const VERSION = "1\.0\.0-rc\.1";/,
  );
  assert.equal(currentVersion(root), "1.0.0-rc.1");
  assert.equal(changesFor(root, "1.0.0-rc.1").size, 0);
});

test("a package left behind is named", () => {
  const { root, write, json } = repo();
  write("packages/ui/package.json", { ...json("packages/ui/package.json"), version: "0.1.0" });
  assert.deepEqual([...changesFor(root, currentVersion(root)).keys()], ["packages/ui/package.json"]);
});

test("what is not a version, a workspace missing from the lockfile and a lost VERSION line are refused", () => {
  const { root, write, json } = repo();
  for (const bad of ["1.0", "v1.0.0", "1.0.0+build", "01.0.0", "1.0.0-", "latest"])
    assert.throws(() => changesFor(root, bad), /is not a version/);
  const lock = json("package-lock.json");
  write("packages/ui/src/index.ts", "export {};\n");
  assert.throws(() => changesFor(root, "1.0.0"), /no longer has the line/);
  delete lock.packages["packages/ui"];
  write("package-lock.json", lock);
  assert.throws(() => changesFor(root, "1.0.0"), /no entry for packages\/ui/);
});
