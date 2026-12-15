#!/usr/bin/env node
// PreToolUse hook: one process runs every guard. Exit 2 blocks the tool call
// and shows stderr to the agent. Any unexpected error also blocks.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checkDrizzle } from "./guards/drizzle.mjs";
import { checkMainBranch } from "./guards/main-branch.mjs";
import { checkMcpMerge, checkMerge } from "./guards/merge.mjs";
import { commands } from "./lib/shell.mjs";

export function evaluate(input, options = {}) {
  const cwd = input.cwd ?? process.cwd();
  const root = options.root ?? process.env.CLAUDE_PROJECT_DIR ?? cwd;
  const ghApi = options.ghApi;
  if (input.tool_name === "Bash") {
    const reasons = [];
    for (const words of commands(input.tool_input?.command ?? "")) {
      reasons.push(...checkMainBranch(words, { cwd }));
      reasons.push(...checkMerge(words, { cwd, ...(ghApi ? { ghApi } : {}) }));
      reasons.push(...checkDrizzle(words, { cwd, root }));
    }
    return [...new Set(reasons)];
  }
  if (String(input.tool_name ?? "").startsWith("mcp__")) {
    return checkMcpMerge(input.tool_name, input.tool_input ?? {}, ghApi ? { ghApi } : {});
  }
  return [];
}

function block(message) {
  process.stderr.write(`Blocked by .claude/hooks/pre-tool-use.mjs: ${message}\n`);
  process.exit(2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch (error) {
    block(`unreadable hook input (${error.message}); failing closed`);
  }
  try {
    const reasons = evaluate(input);
    if (reasons.length) block(reasons.join("; "));
  } catch (error) {
    block(`guard error (${error.message}); failing closed`);
  }
}
