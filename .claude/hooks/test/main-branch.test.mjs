import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate } from "../pre-tool-use.mjs";
import { repoOn, tempDir } from "./helpers.mjs";

const bash = (command, cwd) => evaluate({ tool_name: "Bash", tool_input: { command }, cwd });
const blocked = (command, cwd) => assert.notEqual(bash(command, cwd).length, 0, `expected a block: ${command}`);
const allowed = (command, cwd) => assert.deepEqual(bash(command, cwd), [], `expected no block: ${command}`);

const onMain = repoOn("main");
const onBranch = repoOn("claude/some-work");

test("commit is blocked on main and allowed on a branch", () => {
  blocked('git commit -m "x"', onMain);
  allowed('git commit -s -m "x"', onBranch);
});

test("git -C points the check at another repository", () => {
  blocked(`git -C ${onMain} commit -m x`, onBranch);
  allowed(`git -C ${onBranch} commit -m x`, onMain);
});

test("push to main is blocked whatever the refspec looks like", () => {
  for (const command of [
    "git push origin main",
    "git push origin HEAD:main",
    "git push origin claude/x:refs/heads/main",
    "git push -f origin +feature:main",
    "git push origin :main",
    "git push origin --delete main",
    "git push --all origin",
    "git push --mirror",
  ]) {
    blocked(command, onBranch);
  }
});

test("push with no refspec depends on the current branch", () => {
  blocked("git push", onMain);
  blocked("git push origin HEAD", onMain);
  allowed("git push", onBranch);
  allowed("git push -u origin HEAD", onBranch);
});

test("push of a work branch is allowed", () => {
  allowed("git push -u origin claude/some-work", onBranch);
  allowed("git push -o ci.skip origin claude/some-work", onBranch);
});

test("wrapped and chained commands are still checked", () => {
  blocked('bash -c "git push origin main"', onBranch);
  blocked("git fetch && git push origin main", onBranch);
});

test("other git commands and other directories pass", () => {
  allowed("git status && git log --oneline -3", onMain);
  allowed("git commit -m x", tempDir());
});
