import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate } from "../pre-tool-use.mjs";
import { tempDir, writeFile } from "./helpers.mjs";

const root = tempDir();
writeFile(
  root,
  "package.json",
  JSON.stringify({ scripts: { "db:gen": "drizzle-kit generate --config drizzle.config.ts", build: "tsc -b" } }),
);
writeFile(
  root,
  "packages/core/package.json",
  JSON.stringify({ scripts: { schema: "npx drizzle-kit@1.0.0 generate" } }),
);

const bash = (command) => evaluate({ tool_name: "Bash", tool_input: { command }, cwd: root }, { root });

test("drizzle-kit generate is blocked however it is launched", () => {
  for (const command of [
    "npx drizzle-kit generate",
    "npx drizzle-kit@1.0.0-rc.6 generate --name x",
    "npm exec drizzle-kit -- generate",
    "./node_modules/.bin/drizzle-kit generate",
  ]) {
    assert.match(bash(command).join(), /drizzle-kit generate is blocked/, command);
  }
});

test("a package script that wraps it is blocked too", () => {
  assert.match(bash("npm run db:gen").join(), /db:gen/);
  assert.match(bash("npm run schema -w packages/core").join(), /schema/);
});

test("other drizzle-kit commands and scripts pass", () => {
  assert.deepEqual(bash("npx drizzle-kit check"), []);
  assert.deepEqual(bash("npm run build"), []);
  assert.deepEqual(bash("npm test"), []);
});
