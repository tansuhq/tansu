import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { idProblem, scaffold, templateDir } from "./scaffold.ts";

const USAGE = "usage: npm create tansu-plugin <dir> [-- --id <plugin-id>]";

/** The version of the Tansu packages a new plugin depends on: this package's own. */
export function ownVersion(template: string = templateDir()): string {
  const manifest = JSON.parse(readFileSync(resolve(template, "..", "package.json"), "utf8")) as { version: string };
  return manifest.version;
}

/** Runs the command on `argv` (without node and the script) and returns the exit code. */
export function main(
  argv: readonly string[],
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
  template: string = templateDir(),
): number {
  const args = [...argv];
  const at = args.indexOf("--id");
  const given = at === -1 ? undefined : args.splice(at, 2)[1];
  const [dir, ...extra] = args;
  if (!dir || extra.length > 0 || (at !== -1 && !given)) {
    err(USAGE);
    return 2;
  }
  const target = resolve(dir);
  const id = given ?? basename(target).replace(/^tansu-plugin-/, "");
  const problem = idProblem(id);
  if (problem) {
    err(`${id}: ${problem}; pass another with --id`);
    return 2;
  }
  try {
    const written = scaffold(target, { id, version: ownVersion(template), template });
    out(`Created the plugin ${id} in ${dir} (${written.length} files).`);
    out(
      "Next: npm install, npm test, npm run build. The guide: https://github.com/tansuhq/tansu/blob/main/docs/plugin-guide.md",
    );
    return 0;
  } catch (error) {
    err((error as Error).message);
    return 1;
  }
}
