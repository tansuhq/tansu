import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkDocs, pathLike, slugify } from "../check-docs.mjs";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "tansu-docs-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

test("slugs follow GitHub's rules", () => {
  assert.equal(slugify("3.4 Contracts"), "34-contracts");
  assert.equal(slugify("`asset-balances@1`: who provides it?"), "asset-balances1-who-provides-it");
  assert.equal(slugify("Rule 12 — trusted headers"), "rule-12--trusted-headers");
  assert.equal(slugify("Perché il [modello](x.md)"), "perché-il-modello");
});

test("a clean tree has no findings", () => {
  const root = tree({
    "README.md": '<img src="logo.svg"> See [the guide](docs/guide.md#install-it) and [twice](docs/guide.md#faq-1).\n',
    "logo.svg": "<svg/>",
    "docs/guide.md": "# Guide\n## Install it\n## FAQ\n## FAQ\nBack to [top](#guide). [Site](https://example.com).\n",
  });
  assert.deepEqual(checkDocs(root), []);
});

test("dead links, dead images and missing anchors are reported with their line", () => {
  const root = tree({
    "docs/a.md": "# A\n\n[gone](missing.md)\n![img](img.png)\n[anchor](#nope)\n[other](b.md#nope)\n",
    "docs/b.md": "# B\n",
  });
  assert.deepEqual(checkDocs(root), [
    "docs/a.md:3: dead link: missing.md",
    "docs/a.md:4: dead link: img.png",
    "docs/a.md:5: missing anchor: #nope",
    "docs/a.md:6: missing anchor: b.md#nope",
  ]);
});

test("code blocks and inline code are not links", () => {
  const root = tree({ "docs/a.md": "```md\n[x](nowhere.md)\n```\nUse `[x](nowhere.md)` literally.\n" });
  assert.deepEqual(checkDocs(root), []);
});

test("agent files may cite only paths that exist; other docs may name planned ones", () => {
  const root = tree({
    "CLAUDE.md":
      "Read `docs/real.md` and `docs/planned.md`. The server is `apps/server/`. Data at `/data`, package `@tansuhq/ui`.\n",
    ".claude/notes.md": "See `scripts/missing.mjs`.\n",
    "docs/real.md": "The future layout puts the server in `apps/server/`.\n",
  });
  assert.deepEqual(checkDocs(root), [
    ".claude/notes.md:1: cited path does not exist: scripts/missing.mjs",
    "CLAUDE.md:1: cited path does not exist: docs/planned.md",
    "CLAUDE.md:1: cited path does not exist: apps/server",
  ]);
});

test("archived history is not checked", () => {
  const root = tree({ "docs/history/brief.md": "[x](nowhere.md)\n" });
  assert.deepEqual(checkDocs(root), []);
});

test("pathLike keeps repository paths and drops everything else", () => {
  assert.equal(pathLike("docs/adr/0001-runtime.md"), "docs/adr/0001-runtime.md");
  assert.equal(pathLike("scripts/check-docs.mjs:12"), "scripts/check-docs.mjs");
  assert.equal(pathLike("CONTRIBUTING.md"), "CONTRIBUTING.md");
  for (const token of [
    "/data/plugins",
    "@tansuhq/ui",
    "plugins/<id>",
    "packages/*",
    "npm run verify",
    "YYYY-MM",
    "a/b",
  ]) {
    assert.equal(pathLike(token), null, token);
  }
});

test("the table of variables matches the ones the server reads", () => {
  const config = "const VARIABLES = {\n  TANSU_PORT: { schema: port },\n  TANSU_NEW: {\n    schema: text,\n  },\n};\n";
  const files = (rows) => ({ "packages/core/src/config.ts": config, "docs/operations.md": rows.join("\n") });
  const row = (name) => `| \`${name}\` | unset | Something. |`;
  assert.deepEqual(checkDocs(tree(files([row("TANSU_PORT"), row("TANSU_NEW")]))), []);
  assert.deepEqual(checkDocs(tree(files(["`TANSU_NEW` is only mentioned.", row("TANSU_PORT"), row("TANSU_OLD")]))), [
    "docs/operations.md: TANSU_NEW is not in the table",
    "docs/operations.md: TANSU_OLD is not read by the server",
  ]);
  const moved = { ...files([row("TANSU_PORT")]), "packages/core/src/config.ts": "" };
  assert.match(checkDocs(tree(moved))[0], /no TANSU_\* variable found/);
});
