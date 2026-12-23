import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { builtinsReached, portableEntries } from "../check-portability.mjs";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "tansu-portability-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

test("a clean module bundles for a neutral platform", async () => {
  const root = tree({
    "clean.ts": 'import { twice } from "./lib.ts";\nexport const four: number = twice(2);\n',
    "lib.ts": "export const twice = (n: number) => n * 2;\n",
  });
  assert.deepEqual(await builtinsReached([join(root, "clean.ts")], root), []);
});

test("node:fs, a bare built-in and a dynamic import fail, with the importer named", async () => {
  const root = tree({
    "entry.ts":
      'import "./reads.ts";\nimport "./crypto.ts";\nexport const later = () => import("node:worker_threads");\n',
    "reads.ts": 'import { readFileSync } from "node:fs";\nexport const read = readFileSync;\n',
    "crypto.ts": 'import { createHash } from "crypto";\nexport const hash = createHash;\n',
  });
  const found = await builtinsReached([join(root, "entry.ts")], root);
  assert.deepEqual(found.map(({ id, importer }) => `${importer} -> ${id}`).sort(), [
    "crypto.ts -> crypto",
    "entry.ts -> node:worker_threads",
    "reads.ts -> node:fs",
  ]);
});

test("the portable entries are core, sdk without testing, contracts and every standard plugin", () => {
  const root = tree({
    "plugins/alpha/package.json": JSON.stringify({ exports: { ".": { "@tansuhq/source": "./src/index.ts" } } }),
    "plugins/beta/package.json": JSON.stringify({ exports: "./dist/index.js" }),
    "plugins/beta/src/index.ts": "export default {};\n",
    "plugins/notes.txt": "not a plugin",
  });
  assert.deepEqual(
    portableEntries(root).map((path) => path.slice(root.length + 1)),
    [
      "packages/core/src/index.ts",
      "packages/sdk/src/index.ts",
      "packages/sdk/src/tabular/index.ts",
      "packages/contracts/src/index.ts",
      "packages/contracts/src/conformance/index.ts",
      "plugins/alpha/src/index.ts",
      "plugins/beta/src/index.ts",
    ],
  );
});

test("an import that does not resolve is an error, not a pass", async () => {
  const root = tree({ "entry.ts": 'import "no-such-package";\nexport {};\n' });
  await assert.rejects(
    builtinsReached([join(root, "entry.ts")], root),
    /cannot check every module[\s\S]*no-such-package/,
  );
});
