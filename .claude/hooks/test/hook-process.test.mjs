// End-to-end: the hook binaries as Claude Code runs them, JSON on stdin.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dependabotPr, fakeGhPath, repoOn, runHook, tempDir, writeFile } from "./helpers.mjs";

const onBranch = repoOn("claude/work");
const ghBin = fakeGhPath();
const withGh = (extra) => ({ PATH: `${ghBin}:${process.env.PATH}`, ...extra });

test("pre-tool-use exits 2 with a reason when a guard blocks", () => {
  const result = runHook("pre-tool-use.mjs", {
    tool_name: "Bash",
    tool_input: { command: "git push origin main" },
    cwd: onBranch,
  });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /targets main/);
});

test("pre-tool-use exits 0 for a harmless command", () => {
  const result = runHook("pre-tool-use.mjs", { tool_name: "Bash", tool_input: { command: "ls -la" }, cwd: onBranch });
  assert.equal(result.code, 0, result.stderr);
});

test("pre-tool-use fails closed on unreadable input", () => {
  const result = runHook("pre-tool-use.mjs", "{not json");
  assert.equal(result.code, 2);
  assert.match(result.stderr, /failing closed/);
});

test("the real gh is consulted for the Dependabot exception, and its failure blocks", () => {
  const input = {
    tool_name: "Bash",
    tool_input: { command: "gh api -X PUT repos/acme/widgets/pulls/7/merge -f sha=abc123" },
    cwd: onBranch,
  };
  assert.equal(runHook("pre-tool-use.mjs", input, withGh({ FAKE_GH_OUT: JSON.stringify(dependabotPr()) })).code, 0);
  const failed = runHook("pre-tool-use.mjs", input, withGh({ FAKE_GH_FAIL: "1" }));
  assert.equal(failed.code, 2);
  assert.match(failed.stderr, /failing closed/);
});

test("post-edit-docs reports a dead link after a docs edit", () => {
  const root = tempDir();
  writeFile(root, "docs/a.md", "See [b](b.md).\n");
  const input = { tool_name: "Edit", tool_input: { file_path: `${root}/docs/a.md` }, cwd: root };
  const result = runHook("post-edit-docs.mjs", input, { CLAUDE_PROJECT_DIR: root });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /dead link: b\.md/);
  writeFile(root, "docs/b.md", "# B\n");
  assert.equal(runHook("post-edit-docs.mjs", input, { CLAUDE_PROJECT_DIR: root }).code, 0);
});

test("post-edit-docs ignores files outside the watched areas", () => {
  const root = tempDir();
  writeFile(root, "docs/a.md", "See [b](b.md).\n");
  const input = { tool_name: "Write", tool_input: { file_path: `${root}/src/x.ts` }, cwd: root };
  assert.equal(runHook("post-edit-docs.mjs", input, { CLAUDE_PROJECT_DIR: root }).code, 0);
});
