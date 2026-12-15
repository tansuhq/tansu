import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOOKS_DIR } from "./helpers.mjs";

const root = join(HOOKS_DIR, "..", "..");
const settings = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8"));

test("every hook command runs a script that exists", () => {
  const commands = Object.values(settings.hooks).flatMap((entries) =>
    entries.flatMap((entry) => entry.hooks.map((h) => h.command)),
  );
  assert.ok(commands.length >= 3);
  for (const command of commands) {
    const script = /\$CLAUDE_PROJECT_DIR\/([^"\s]+)/.exec(command)?.[1];
    assert.ok(script, `command does not name a project script: ${command}`);
    assert.ok(existsSync(join(root, script)), `missing hook script: ${script}`);
  }
});

test("the guards cover Bash and the MCP merge tools; the docs hook covers edits", () => {
  const pre = settings.hooks.PreToolUse.map((entry) => new RegExp(`^(?:${entry.matcher})$`));
  assert.ok(pre.some((m) => m.test("Bash")));
  assert.ok(pre.some((m) => m.test("mcp__github__merge_pull_request")));
  const post = settings.hooks.PostToolUse.map((entry) => new RegExp(`^(?:${entry.matcher})$`));
  for (const tool of ["Edit", "Write", "MultiEdit"])
    assert.ok(
      post.some((m) => m.test(tool)),
      tool,
    );
});
