#!/usr/bin/env node
// Rule 16 (docs/architecture/rules-registry.md): every standard plugin in
// plugins/ has a valid manifest and every file it references. Rule 19: it
// names no table but its own. Runs the CLI's validator and the SDK's
// ownership check from source so `verify` needs no build; start it with
// `node --conditions=@tansuhq/source`.
import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { main } from "../packages/cli/src/main.ts";
import { checkTableOwnership } from "../packages/sdk/src/testing/ownership.ts";

const root = resolve(process.argv[2] ?? join(import.meta.dirname, ".."));
const parent = join(root, "plugins");
const dirs = existsSync(parent)
  ? readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => relative(process.cwd(), join(parent, entry.name)) || ".")
      .sort()
  : [];

if (dirs.length === 0) console.log("plugins: none in plugins/ yet");
else {
  process.exitCode = main(["plugin", "validate", ...dirs]);
  // A plugin whose manifest failed has been reported; the ownership check needs a valid one.
  if (process.exitCode === 0)
    for (const dir of dirs)
      for (const { file, line, table, clause } of await checkTableOwnership(dir)) {
        console.error(`${dir}/${file}:${line}: ${clause} names ${table}, not a table of this plugin (rule 19)`);
        process.exitCode = 1;
      }
}
