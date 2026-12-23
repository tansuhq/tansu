import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { usePackedPackages } from "../new-plugin.mjs";
import { fileSpecs, withSpecs } from "../pack-packages.mjs";
import { instancePackage } from "../try-plugin.mjs";

const SDK = "@tansuhq/sdk";

test("withSpecs points the Tansu packages at the tarballs, direct or not, and leaves the others", () => {
  const specs = fileSpecs({ [SDK]: "sdk.tgz", "@tansuhq/contracts": "contracts.tgz" }, "packed");
  const manifest = { name: "x", dependencies: { [SDK]: "1.0.0", hono: "5.0.0" }, overrides: { hono: "5.0.1" } };
  assert.deepEqual(withSpecs(manifest, specs), {
    name: "x",
    dependencies: { [SDK]: "file:packed/sdk.tgz", hono: "5.0.0" },
    overrides: { hono: "5.0.1", [SDK]: "file:packed/sdk.tgz", "@tansuhq/contracts": "file:packed/contracts.tgz" },
  });
  assert.equal(manifest.dependencies[SDK], "1.0.0");
});

test("usePackedPackages packs into the plugin and drops what npm resolved from older tarballs", () => {
  const dir = mkdtempSync(join(tmpdir(), "tansu-new-plugin-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { [SDK]: "0.0.0" } }));
  writeFileSync(join(dir, "package-lock.json"), "{}");
  mkdirSync(join(dir, ".tansu-packages"));
  writeFileSync(join(dir, ".tansu-packages", "old.tgz"), "");
  const pack = (_root, into) => {
    mkdirSync(into);
    writeFileSync(join(into, "sdk.tgz"), "");
    return { [SDK]: "sdk.tgz", "create-tansu-plugin": "create.tgz" };
  };
  usePackedPackages("/clone", dir, pack);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  assert.equal(manifest.dependencies[SDK], "file:.tansu-packages/sdk.tgz");
  assert.deepEqual(manifest.overrides, { [SDK]: "file:.tansu-packages/sdk.tgz" });
  assert.equal(existsSync(join(dir, "package-lock.json")), false);
  assert.equal(existsSync(join(dir, ".tansu-packages", "old.tgz")), false);
});

test("instancePackage installs only the plugin, with its tarballs found from the plugin's folder", () => {
  const plugin = { name: "tansu-plugin-x", overrides: { [SDK]: "file:.tansu-packages/sdk.tgz", hono: "5.0.1" } };
  assert.deepEqual(instancePackage(plugin, "/work/x", "/data/plugins/x.tgz"), {
    private: true,
    dependencies: { "tansu-plugin-x": "file:/data/plugins/x.tgz" },
    overrides: { [SDK]: "file:/work/x/.tansu-packages/sdk.tgz", hono: "5.0.1" },
  });
  assert.deepEqual(instancePackage({ name: "y" }, "/work/y", "/t.tgz").overrides, {});
});
