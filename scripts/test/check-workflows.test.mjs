import assert from "node:assert/strict";
import { test } from "node:test";
import { workflowProblems } from "../check-workflows.mjs";

const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";

test("a pinned workflow with permissions passes", () => {
  const text = `name: x\npermissions:\n  contents: read\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@${SHA} # v7\n      - uses: ./.github/actions/local\n      - uses: docker://alpine@sha256:${"a".repeat(64)}\n`;
  assert.deepEqual(workflowProblems("w.yml", text), []);
});

test("tags, short SHAs, missing comments and missing permissions are reported", () => {
  const text = `name: x\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@v7\n      - uses: actions/setup-node@3d3c42e\n      - uses: actions/cache@${SHA}\n      - uses: docker://alpine:3\n`;
  assert.deepEqual(workflowProblems("w.yml", text), [
    "w.yml: no top-level permissions",
    "w.yml:5: action not pinned to a full commit SHA: actions/checkout@v7",
    "w.yml:6: action not pinned to a full commit SHA: actions/setup-node@3d3c42e",
    'w.yml:7: pinned action has no "# vX" version comment',
    "w.yml:8: docker image not pinned by digest: docker://alpine:3",
  ]);
});

test("a SHA-256 commit id is a full pin; other lengths are not", () => {
  const sha256 = "27dab6b121363001ec92228b15c5248f32105343a18132036a98a33e19f9381d";
  const text = `name: x\npermissions: {}\njobs:\n  a:\n    steps:\n      - uses: example/action@${sha256} # v1\n      - uses: example/action@${sha256.slice(0, 50)} # v1\n`;
  assert.deepEqual(workflowProblems("w.yml", text), [
    `w.yml:7: action not pinned to a full commit SHA: example/action@${sha256.slice(0, 50)}`,
  ]);
});
