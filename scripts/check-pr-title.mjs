#!/usr/bin/env node
// PR title check (rule 5, docs/architecture/rules-registry.md). The title
// becomes the commit subject on main, so it follows Conventional Commits:
//   type(scope)!: description
// Usage: PR_TITLE="..." node scripts/check-pr-title.mjs   (or pass it as argv[2])
// PR_AUTHOR is the login that opened the PR. Dependabot writes its own titles,
// capitalised and often long, so those two rules do not apply to it. The
// exemption reads the author, never the title: anyone can write "Bump".
import { pathToFileURL } from "node:url";

export const TYPES = ["feat", "fix", "docs", "refactor", "perf", "test", "build", "ci", "chore", "revert", "style"];
export const MAX_LENGTH = 72;
export const DEPENDABOT = "dependabot[bot]";

export function titleProblems(title, author) {
  const problems = [];
  const generated = author === DEPENDABOT;
  const value = String(title ?? "");
  const match = /^([a-z]+)(\(([^)]*)\))?(!)?: (.*)$/.exec(value);
  if (!match) {
    return [`expected "type(scope): description", got "${value}"`];
  }
  const [, type, , scope, , description] = match;
  if (!TYPES.includes(type)) problems.push(`unknown type "${type}"; use one of ${TYPES.join(", ")}`);
  if (scope !== undefined && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(scope)) {
    problems.push(`scope "${scope}" must be kebab-case (a package, plugin or area id)`);
  }
  if (!description.trim() || description !== description.trim()) problems.push("description is empty or padded");
  if (/[.!?]$/.test(description)) problems.push("description ends with punctuation");
  if (!generated && /^[A-Z][a-z]/.test(description))
    problems.push("description starts with a capitalised word; use the imperative in lower case");
  if (!generated && value.length > MAX_LENGTH)
    problems.push(`title is ${value.length} characters; the limit is ${MAX_LENGTH}`);
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const title = process.argv[2] ?? process.env.PR_TITLE;
  const problems = titleProblems(title, process.env.PR_AUTHOR);
  if (problems.length) {
    console.error(`PR title rejected:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    console.error('Example: "feat(expenses): add pareto by merchant"');
    process.exit(1);
  }
  console.log(`PR title OK: ${title}`);
}
