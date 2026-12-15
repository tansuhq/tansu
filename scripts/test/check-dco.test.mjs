import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commitsIn, signoffProblem } from "../check-dco.mjs";

const dependabot = ["dependabot[bot]", "49699333+dependabot[bot]@users.noreply.github.com"];

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, args, who = ["Ada", "ada@example.invalid"]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...env,
      GIT_AUTHOR_NAME: who[0],
      GIT_AUTHOR_EMAIL: who[1],
      GIT_COMMITTER_NAME: who[0],
      GIT_COMMITTER_EMAIL: who[1],
    },
  }).trim();

function commit(cwd, file, message, who) {
  writeFileSync(join(cwd, file), file);
  git(cwd, ["add", file], who);
  git(cwd, ["commit", "-q", "-m", message], who);
}

test("checks every non-merge commit between base and head", () => {
  const repo = mkdtempSync(join(tmpdir(), "tansu-dco-"));
  git(repo, ["init", "-q", "-b", "main"]);
  commit(repo, "base", "base");
  const base = git(repo, ["rev-parse", "HEAD"]);
  git(repo, ["checkout", "-q", "-b", "work"]);
  commit(repo, "a", "signed\n\nSigned-off-by: Ada <ada@example.invalid>");
  commit(repo, "b", "unsigned");
  commit(repo, "c", "signed by someone else\n\nSigned-off-by: Bob <bob@example.invalid>");
  commit(repo, "d", "case differs\n\nSigned-off-by: Ada <ADA@Example.invalid>");
  commit(repo, "f", "bump a dependency\n\nSigned-off-by: dependabot[bot] <support@github.com>", dependabot);
  git(repo, ["checkout", "-q", "main"]);
  commit(repo, "e", "on main");
  git(repo, ["checkout", "-q", "work"]);
  git(repo, ["merge", "-q", "--no-edit", "main"]);
  const summary = (from) =>
    commitsIn(from, "HEAD", repo)
      .map((c) => [c.body.split("\n")[0], signoffProblem(c)])
      .sort(([a], [b]) => a.localeCompare(b));
  // Against the current main (what CI uses), main's own commits are out of range.
  assert.deepEqual(summary("main"), [
    ["bump a dependency", null],
    ["case differs", null],
    ["Merge branch 'main' into work", null],
    ["signed", null],
    ["signed by someone else", "no Signed-off-by matches the author e-mail <ada@example.invalid>"],
    ["unsigned", "no Signed-off-by trailer"],
  ]);
  // Against a stale base they would be judged too: CI must fetch the base branch.
  assert.deepEqual(
    summary(base).find(([subject]) => subject === "on main"),
    ["on main", "no Signed-off-by trailer"],
  );
});
