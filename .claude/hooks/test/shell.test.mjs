import assert from "node:assert/strict";
import { test } from "node:test";
import { commands, gitInvocations } from "../lib/shell.mjs";

test("splits on shell separators", () => {
  assert.deepEqual(commands("cd x && git push; echo ok | cat"), [
    ["cd", "x"],
    ["git", "push"],
    ["echo", "ok"],
    ["cat"],
  ]);
});

test("keeps quoted words whole and re-parses those with spaces", () => {
  assert.deepEqual(commands(`bash -c "git push origin main"`), [
    ["git", "push", "origin", "main"],
    ["bash", "-c", "git push origin main"],
  ]);
});

test("sees inside command substitution and subshells", () => {
  const found = commands("echo $(git push origin main) (gh pr merge 1)");
  assert.ok(found.some((words) => words.join(" ") === "git push origin main"));
  assert.ok(found.some((words) => words.join(" ") === "gh pr merge 1"));
});

test("joins line continuations", () => {
  assert.deepEqual(commands("git push \\\n  origin main"), [["git", "push", "origin", "main"]]);
});

test("finds git after wrappers and global options", () => {
  assert.deepEqual(gitInvocations(["sudo", "/usr/bin/git", "-C", "repo", "-c", "a=b", "push", "origin"]), [
    { dir: "repo", sub: "push", args: ["origin"] },
  ]);
});
