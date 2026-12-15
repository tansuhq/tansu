#!/usr/bin/env node
// PostToolUse hook: after an edit to CLAUDE.md, AGENTS.md, docs/ or .claude/,
// run the docs check and report dead references at once (exit 2 shows stderr
// to the agent; the edit itself has already happened).
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkDocs } from "../../scripts/check-docs.mjs";

export function watched(rel) {
  return rel === "CLAUDE.md" || rel === "AGENTS.md" || rel.startsWith("docs/") || rel.startsWith(".claude/");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8"));
    const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd();
    const file = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
    if (!file) process.exit(0);
    const rel = relative(root, resolve(input.cwd ?? root, file));
    if (!watched(rel)) process.exit(0);
    const findings = checkDocs(root);
    if (findings.length) {
      process.stderr.write(`Docs check after editing ${rel}:\n${findings.map((f) => `  ${f}`).join("\n")}\n`);
      process.exit(2);
    }
  } catch (error) {
    process.stderr.write(`post-edit-docs hook failed: ${error.message}\n`);
    process.exit(2);
  }
}
