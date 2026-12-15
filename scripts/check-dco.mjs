#!/usr/bin/env node
// DCO check (rule 6, docs/architecture/rules-registry.md). Every non-merge
// commit in base..head carries a "Signed-off-by:" trailer whose e-mail matches
// the commit author's. Merge commits (a branch updated from main) are skipped:
// they add no authored change of their own. Commits authored by a GitHub App
// (Dependabot) are skipped as well: an app cannot certify the DCO, and
// Dependabot signs off with an address that differs from its author address.
// Usage: node scripts/check-dco.mjs <base> <head> [repo-dir]
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const FIELD = "\x1f";
const RECORD = "\x1e";

export function commitsIn(base, head, cwd = process.cwd()) {
  const log = execFileSync(
    "git",
    ["log", `--format=%H${FIELD}%P${FIELD}%an${FIELD}%ae${FIELD}%B${RECORD}`, `${base}..${head}`],
    { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return log
    .split(RECORD)
    .map((chunk) => chunk.replace(/^\n/, ""))
    .filter(Boolean)
    .map((chunk) => {
      const [sha, parents, name, email, body] = chunk.split(FIELD);
      return { sha, parents: parents.split(" ").filter(Boolean), name, email, body };
    });
}

export function isAppAuthor(email) {
  return /\[bot\]@users\.noreply\.github\.com$/i.test(email);
}

export function signoffProblem(commit) {
  if (commit.parents.length > 1 || isAppAuthor(commit.email)) return null;
  const signoffs = [...commit.body.matchAll(/^Signed-off-by:\s*(.+?)\s*<([^>]+)>\s*$/gim)];
  if (signoffs.length === 0) return "no Signed-off-by trailer";
  const author = commit.email.toLowerCase();
  if (!signoffs.some((s) => s[2].toLowerCase() === author)) {
    return `no Signed-off-by matches the author e-mail <${commit.email}>`;
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head, dir] = process.argv.slice(2);
  if (!base || !head) {
    console.error("usage: check-dco.mjs <base> <head> [repo-dir]");
    process.exit(2);
  }
  const failures = commitsIn(base, head, dir)
    .map((commit) => ({ commit, problem: signoffProblem(commit) }))
    .filter((entry) => entry.problem);
  if (failures.length) {
    for (const { commit, problem } of failures) console.error(`${commit.sha.slice(0, 12)}: ${problem}`);
    console.error(
      "Sign off with `git commit -s`; for existing commits, `git rebase --signoff <base>` (see CONTRIBUTING.md).",
    );
    process.exit(1);
  }
  console.log("DCO: every commit is signed off");
}
