import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { acceptedRisks, allowlistProblems } from "../check-audit-allowlist.mjs";

const RISKS = `# Accepted risks

## AR-1. Something with a trigger

- **Risk.** A risk.
- **Trigger.** When it gets worse.

## AR-2. Something without one

- **Risk.** Another.
- **Trigger.**

## Not a risk

- **Trigger.** Ignored: outside any AR section.
`;

test("reads each accepted risk and whether it has a trigger", () => {
  assert.deepEqual(
    [...acceptedRisks(RISKS)],
    [
      ["AR-1", true],
      ["AR-2", false],
    ],
  );
});

test("an empty allowlist passes, and so does an entry naming a risk with a trigger", () => {
  assert.deepEqual(allowlistProblems({ allowlist: [] }, RISKS), []);
  assert.deepEqual(allowlistProblems({}, RISKS), []);
  const config = { allowlist: [{ "GHSA-aaaa-bbbb-cccc": { active: true, notes: "AR-1: dev-only, never shipped" } }] };
  assert.deepEqual(allowlistProblems(config, RISKS), []);
});

test("an entry without a risk, with an unknown one or with one lacking a trigger fails", () => {
  const config = {
    allowlist: [
      "GHSA-0000-0000-0000",
      { "GHSA-1111-1111-1111": { notes: "we think it is fine" }, "GHSA-2222-2222-2222": {} },
      { "GHSA-3333-3333-3333|vite>*": { notes: "AR-99" } },
      { "GHSA-4444-4444-4444": { notes: "see AR-2" } },
    ],
  };
  assert.deepEqual(allowlistProblems(config, RISKS), [
    'audit-ci.json: GHSA-0000-0000-0000: names no accepted risk; write { "GHSA-0000-0000-0000": { "notes": "AR-<n>: …" } }',
    "audit-ci.json: GHSA-1111-1111-1111: its notes name no accepted risk (AR-<n>)",
    "audit-ci.json: GHSA-2222-2222-2222: its notes name no accepted risk (AR-<n>)",
    "audit-ci.json: GHSA-3333-3333-3333|vite>*: AR-99 is not in accepted-risks.md",
    "audit-ci.json: GHSA-4444-4444-4444: AR-2 has no trigger in accepted-risks.md",
  ]);
  assert.deepEqual(allowlistProblems({ allowlist: "GHSA-0000-0000-0000" }, RISKS), [
    "audit-ci.json: allowlist is not a list",
  ]);
});

test("the repository's allowlist passes against its accepted risks", () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  assert.deepEqual(
    allowlistProblems(JSON.parse(read("audit-ci.json")), read("docs/architecture/accepted-risks.md")),
    [],
  );
  // Every real entry has a trigger: the format this check reads is the file's.
  assert.ok([...acceptedRisks(read("docs/architecture/accepted-risks.md")).values()].every(Boolean));
});
