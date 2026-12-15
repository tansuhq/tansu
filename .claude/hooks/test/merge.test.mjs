import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate } from "../pre-tool-use.mjs";
import { dependabotPr, repoOn } from "./helpers.mjs";

const cwd = repoOn("claude/work", "git@github.com:acme/widgets.git");
const ghReturning = (pr) => () => JSON.stringify(pr);
const ghFailing = () => {
  throw new Error("HTTP 502: Bad Gateway");
};
const bash = (command, ghApi = ghFailing) => evaluate({ tool_name: "Bash", tool_input: { command }, cwd }, { ghApi });
const mcp = (tool_name, tool_input, ghApi = ghFailing) => evaluate({ tool_name, tool_input, cwd }, { ghApi });

test("gh pr merge is blocked", () => {
  assert.match(bash("gh pr merge 12 --squash").join(), /enable auto-merge/);
  assert.notEqual(bash("gh pr merge https://github.com/acme/widgets/pull/12 --squash").length, 0);
  assert.notEqual(bash("gh pr merge some-branch --squash").length, 0);
});

test("enabling auto-merge is allowed", () => {
  assert.deepEqual(bash("gh pr merge 12 --auto --squash"), []);
  assert.deepEqual(bash("gh api -X PUT repos/acme/widgets/pulls/12/ccr/auto_merge -f merge_method=squash"), []);
  assert.deepEqual(
    bash("gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'"),
    [],
  );
});

test("the REST merge endpoint is blocked through any client", () => {
  assert.notEqual(bash("gh api -X PUT repos/acme/widgets/pulls/12/merge -f merge_method=squash").length, 0);
  assert.notEqual(bash("gh api --method PUT /repos/acme/widgets/pulls/12/merge").length, 0);
  assert.notEqual(bash("curl -X PUT https://api.github.com/repos/acme/widgets/pulls/12/merge").length, 0);
  assert.notEqual(bash("gh api -X PUT 'repos/{owner}/{repo}/pulls/12/merge'").length, 0);
});

test("the GraphQL merge mutation is blocked", () => {
  assert.notEqual(
    bash(`gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`)
      .length,
    0,
  );
});

test("a clean Dependabot PR merged with its head SHA pinned is allowed", () => {
  const ok = ghReturning(dependabotPr());
  assert.deepEqual(
    bash("gh api -X PUT repos/acme/widgets/pulls/12/merge -f sha=abc123 -f merge_method=squash", ok),
    [],
  );
  assert.deepEqual(bash("gh api -X PUT 'repos/{owner}/{repo}/pulls/12/merge' -f sha=abc123", ok), []);
  assert.deepEqual(bash("gh pr merge 12 --squash --match-head-commit abc123", ok), []);
  assert.deepEqual(
    mcp("mcp__github__merge_pull_request", { owner: "acme", repo: "widgets", pullNumber: 12, sha: "abc123" }, ok),
    [],
  );
});

test("the Dependabot exception fails on every unmet condition", () => {
  const cases = [
    [{ user: { login: "someone" } }, /not a Dependabot PR/],
    [{ head: { sha: "other" } }, /not the head/],
    [{ mergeable_state: "blocked" }, /not clean/],
    [{ mergeable_state: "unknown" }, /not clean/],
    [{ state: "closed" }, /closed/],
    [{ title: "build(deps): bump left-pad from 1.3.0 to 2.0.0" }, /major bump/],
  ];
  for (const [override, pattern] of cases) {
    const reasons = bash(
      "gh api -X PUT repos/acme/widgets/pulls/12/merge -f sha=abc123",
      ghReturning(dependabotPr(override)),
    );
    assert.match(reasons.join(), pattern);
  }
});

test("without a pinned SHA even Dependabot is blocked", () => {
  assert.notEqual(bash("gh api -X PUT repos/acme/widgets/pulls/12/merge", ghReturning(dependabotPr())).length, 0);
});

test("an API error blocks the merge", () => {
  assert.match(
    bash("gh api -X PUT repos/acme/widgets/pulls/12/merge -f sha=abc123", ghFailing).join(),
    /failing closed/,
  );
});

test("MCP merge tools are blocked, auto-merge tools are not", () => {
  assert.notEqual(mcp("mcp__github__merge_pull_request", { owner: "acme", repo: "widgets", pullNumber: 12 }).length, 0);
  assert.deepEqual(mcp("mcp__github__enable_pr_auto_merge", { owner: "acme", repo: "widgets", pullNumber: 12 }), []);
  assert.deepEqual(mcp("mcp__github__get_pull_request", { owner: "acme", repo: "widgets", pullNumber: 12 }), []);
});
