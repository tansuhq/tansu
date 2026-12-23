import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { publishOrder, releasePlan, tagProblems, tarballOf, versionManifest } from "../release.mjs";

const tagsOf = (version, tags) => releasePlan(version, tags).imageTags;

test("a stable release moves its line, its major and latest", () => {
  assert.deepEqual(releasePlan("1.0.0", ["v1.0.0", "v1.0.0-rc.1", "v0.9.0", "notes"]), {
    version: "1.0.0",
    prerelease: false,
    latest: true,
    npmTag: "latest",
    imageTags: ["1.0", "1", "latest"],
  });
  // By number, not by text.
  assert.equal(releasePlan("1.10.0", ["v1.9.3"]).latest, true);
});

test("a pre-release never becomes latest, not even when it is the first release", () => {
  for (const tags of [[], ["v0.9.0"]])
    assert.deepEqual(releasePlan("1.0.0-rc.1", tags), {
      version: "1.0.0-rc.1",
      prerelease: true,
      latest: false,
      npmTag: "next",
      imageTags: [],
    });
});

test("a fix to an old line leaves the newer ones where they are", () => {
  assert.deepEqual(tagsOf("1.2.4", ["v1.2.3", "v1.3.0", "v2.0.0"]), ["1.2"]);
  assert.deepEqual(tagsOf("1.3.1", ["v1.2.3", "v1.3.0", "v2.0.0"]), ["1.3", "1"]);
  assert.deepEqual(releasePlan("1.2.4", ["v2.0.0"]).npmTag, "release-1.2");
  // The tag of a release that was forgotten and comes after a newer one.
  assert.deepEqual(tagsOf("1.2.2", ["v1.2.3"]), []);
});

test("a tag must match the packages, be on main, and not be the placeholder", () => {
  assert.deepEqual(tagProblems("v1.0.0", "1.0.0", true), []);
  assert.equal(tagProblems("v1.0.1", "1.0.0", true).length, 1);
  assert.equal(tagProblems("1.0.0", "1.0.0", true).length, 1);
  assert.equal(tagProblems("v1.0.0", "1.0.0", false).length, 1);
  assert.equal(tagProblems("v0.0.0", "0.0.0", true).length, 1);
});

test("packages are published after what they depend on", () => {
  const packages = [
    { name: "cli", dependencies: { sdk: "1", ui: "1", zod: "4" } },
    { name: "contracts" },
    { name: "sdk", dependencies: { contracts: "1" } },
    { name: "ui", peerDependencies: { sdk: "1", react: "19" } },
  ];
  assert.deepEqual(
    publishOrder(packages).map(({ name }) => name),
    ["contracts", "sdk", "ui", "cli"],
  );
  assert.throws(
    () =>
      publishOrder([
        { name: "a", dependencies: { b: "1" } },
        { name: "b", dependencies: { a: "1" } },
      ]),
    /depend on each other/,
  );
  assert.equal(tarballOf({ name: "@tansuhq/sdk", version: "1.0.0-rc.1" }), "tansuhq-sdk-1.0.0-rc.1.tgz");
});

test("the version manifest has the shape the update check reads", () => {
  assert.deepEqual(versionManifest("1.2.3"), {
    latest: "1.2.3",
    notes: "https://github.com/tansuhq/tansu/releases/tag/v1.2.3",
  });
});

test("plan reads the tag against git, and hands its answer to the workflow", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-release-"));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], { cwd: root });
  mkdirSync(join(root, "packages/core"), { recursive: true });
  cpSync(new URL("..", import.meta.url).pathname, join(root, "scripts"), { recursive: true });
  writeFileSync(join(root, "packages/core/package.json"), '{ "version": "1.0.0" }');
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "one");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const file = join(root, "output");
  const plan = (...args) =>
    spawnSync(process.execPath, [join(root, "scripts/release.mjs"), "plan", ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: file },
    });
  assert.match(plan().stdout, /^publish=false$/m);
  assert.equal(plan("v1.0.0").status, 0);
  assert.match(
    readFileSync(file, "utf8"),
    /publish=true\nversion=1\.0\.0\n.*npm-tag=latest\nimage-tags=1\.0 1 latest\n$/s,
  );
  assert.match(plan("v1.0.1").stderr, /the packages are at 1\.0\.0/);
  git("commit", "-q", "--allow-empty", "-m", "two");
  const off = plan("v1.0.0");
  assert.equal(off.status, 1);
  assert.match(off.stderr, /not on main/);
});
