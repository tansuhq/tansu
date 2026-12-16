#!/usr/bin/env node
// Rule 16 (docs/architecture/rules-registry.md): every standard plugin in
// plugins/ has a valid manifest and every file it references. Rule 19: it
// names no table but its own. Rule 20: for every contract it provides, a
// test imports @tansuhq/contracts/conformance and names the contract id. Runs the CLI's validator and the SDK's
// ownership check from source so `verify` needs no build; start it with
// `node --conditions=@tansuhq/source`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
  // --unbuilt: verify runs before the build that writes custom pages' modules.
  process.exitCode = main(["plugin", "validate", "--unbuilt", ...dirs]);
  // A plugin whose manifest failed has been reported; the ownership check needs a valid one.
  if (process.exitCode === 0)
    for (const dir of dirs)
      for (const { file, line, table, clause } of await checkTableOwnership(dir)) {
        console.error(`${dir}/${file}:${line}: ${clause} names ${table}, not a table of this plugin (rule 19)`);
        process.exitCode = 1;
      }
  if (process.exitCode === 0)
    for (const dir of dirs) {
      // Rule 12: a standard plugin runs wherever Tansu does.
      const { runtimes = [] } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).tansu;
      if (runtimes.length > 0 && !(runtimes.includes("node") && runtimes.includes("workerd"))) {
        console.error(`${dir}: a standard plugin declares runtimes ["node", "workerd"] (rule 12)`);
        process.exitCode = 1;
      }
    }
  if (process.exitCode === 0)
    for (const dir of dirs)
      for (const contractId of missingConformance(dir)) {
        console.error(`${dir}: provides ${contractId} but no test runs its conformance suite (rule 20)`);
        process.exitCode = 1;
      }
}

/** The provided contracts that no file under test/ checks with its conformance suite. */
function missingConformance(dir) {
  const { tansu } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const tests = join(dir, "test");
  const sources = existsSync(tests)
    ? readdirSync(tests, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name))
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
        .filter((source) => source.includes("@tansuhq/contracts/conformance"))
    : [];
  return (tansu.provides ?? []).filter(
    (contractId) => !sources.some((source) => source.includes(`"${contractId}"`) || source.includes(`'${contractId}'`)),
  );
}
