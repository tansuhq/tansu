import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { packageProblems, publicPackages } from "../check-packages.mjs";

const manifest = (extra = {}) => ({
  name: "@tansuhq/sdk",
  description: "What a plugin is written with.",
  repository: { type: "git", url: "git+https://github.com/tansuhq/tansu.git", directory: "packages/sdk" },
  publishConfig: { access: "public" },
  exports: {
    ".": { "@tansuhq/source": "./src/index.ts", types: "./dist/src/index.d.ts", default: "./dist/src/index.js" },
    "./tokens.css": "./src/tokens.css",
  },
  ...extra,
});
const FILES = [
  "LICENSE",
  "README.md",
  "package.json",
  "dist/src/index.js",
  "dist/src/index.js.map",
  "dist/src/index.d.ts",
  "src/tokens.css",
];
const problems = (files, extra) => packageProblems("packages/sdk", manifest(extra), files, new Set(["@tansuhq/core"]));

test("a package with its entry points, README and licence passes; the source condition is not an entry point", () => {
  assert.deepEqual(problems(FILES), []);
});

test("a missing entry point, bin, README or licence is named", () => {
  const without = (...gone) => FILES.filter((file) => !gone.includes(file));
  assert.deepEqual(problems(without("dist/src/index.d.ts", "src/tokens.css")), [
    "packages/sdk: the entry point ./dist/src/index.d.ts is not in the package",
    "packages/sdk: the entry point ./src/tokens.css is not in the package",
  ]);
  assert.deepEqual(problems(FILES, { bin: { tansu: "./dist/src/bin.js" } }), [
    "packages/sdk: the entry point ./dist/src/bin.js is not in the package",
  ]);
  assert.deepEqual(problems(without("README.md", "LICENSE")), [
    "packages/sdk: has no README.md",
    "packages/sdk: has no LICENSE",
  ]);
  assert.deepEqual(problems(FILES, { exports: undefined }), ["packages/sdk: has no entry point"]);
});

test("sources, tests and build leftovers are refused, except in the template a new plugin starts from", () => {
  assert.deepEqual(
    problems([...FILES, "src/index.ts", "dist/test/index.test.js", "src/a.test.js", "dist/tsconfig.tsbuildinfo"]),
    [
      "packages/sdk: ships the source src/index.ts",
      "packages/sdk: ships the test dist/test/index.test.js",
      "packages/sdk: ships the test src/a.test.js",
      "packages/sdk: ships dist/tsconfig.tsbuildinfo, which a build left behind",
    ],
  );
  assert.deepEqual(problems([...FILES, "template/src/index.ts", "template/test/notes.test.ts"]), []);
  assert.deepEqual(problems([...FILES, "template/dist/src/index.js"]), [
    "packages/sdk: ships template/dist/src/index.js, which a build left behind",
  ]);
});

test("the manifest says where the package comes from, is public and needs nothing private", () => {
  assert.deepEqual(
    problems(FILES, {
      description: undefined,
      publishConfig: undefined,
      repository: { type: "git", url: "git+https://github.com/tansuhq/tansu.git", directory: "packages/ui" },
      dependencies: { "@tansuhq/core": "0.0.0", zod: "4.6.7" },
    }),
    [
      "packages/sdk: has no description",
      'packages/sdk: publishConfig.access is not "public"',
      "packages/sdk: repository is not git+https://github.com/tansuhq/tansu.git with directory packages/sdk",
      "packages/sdk: depends on @tansuhq/core, which is not published",
    ],
  );
});

test("five packages are public; the server's own are private", () => {
  assert.deepEqual(publicPackages(join(import.meta.dirname, "..", "..")), [
    "packages/cli",
    "packages/contracts",
    "packages/create-tansu-plugin",
    "packages/sdk",
    "packages/ui",
  ]);
});
