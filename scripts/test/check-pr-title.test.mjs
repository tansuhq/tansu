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
