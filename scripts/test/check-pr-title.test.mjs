import assert from "node:assert/strict";
import { test } from "node:test";
import { titleProblems } from "../check-pr-title.mjs";

test("accepts Conventional Commits titles", () => {
  for (const title of [
    "feat(expenses): add pareto by merchant",
    "fix: keep the open top band as null",
    "docs(adr): record the sqlite driver spike",
    "build(deps): bump the minor-and-patch group with 3 updates",
    "feat(sdk)!: rename definePlugin options",
    "chore: update README for the quick start",
  ]) {
    assert.deepEqual(titleProblems(title), [], title);
  }
});

test("rejects titles that would make a poor commit subject", () => {
  const cases = [
    ["Add pareto chart", /expected "type\(scope\): description"/],
    ["feature(expenses): add pareto", /unknown type/],
    ["feat(Expenses): add pareto", /kebab-case/],
    ["feat(expenses): add pareto.", /punctuation/],
    ["feat(expenses): Add pareto", /capitalised/],
    ["feat:add pareto", /expected/],
    [`feat(expenses): ${"x".repeat(80)}`, /limit is 72/],
    [undefined, /expected/],
  ];
  for (const [title, pattern] of cases) {
    assert.match(titleProblems(title).join("\n"), pattern, String(title));
  }
});

// The titles of Dependabot's first two PRs (#155, #156).
const DEPENDABOT_TITLES = [
  "ci(deps): Bump the actions-minor-and-patch group across 1 directory with 2 updates",
  "build(deps-dev): Bump @playwright/test from 1.65.2 to 1.66.0 in the npm-minor-and-patch group",
];

test("accepts the titles Dependabot writes, from Dependabot only", () => {
  for (const title of DEPENDABOT_TITLES) {
    assert.deepEqual(titleProblems(title, "dependabot[bot]"), [], title);
    for (const author of [undefined, "", "someone", "dependabot"]) {
      assert.match(titleProblems(title, author).join("\n"), /capitalised[\s\S]*limit is 72/, String(author));
    }
  }
});

test("keeps the other rules for Dependabot", () => {
  const cases = [
    ["Bump vitest from 1 to 2", /expected/],
    ["deps(npm): Bump vitest", /unknown type/],
    ["build(Deps): Bump vitest", /kebab-case/],
    ["build(deps): Bump vitest.", /punctuation/],
  ];
  for (const [title, pattern] of cases) {
    assert.match(titleProblems(title, "dependabot[bot]").join("\n"), pattern, title);
  }
});
