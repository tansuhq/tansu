import { checkTheme } from "./theme.ts";
import { validatePlugin } from "./validate.ts";

const USAGE = "usage: tansu plugin validate [--unbuilt] <dir> [<dir>…]\n       tansu theme check <dir> [<dir>…]";

type Run = (dir: string, flags: ReadonlySet<string>) => { field: string; message: string }[];

/** Each command with the flags it accepts. */
const COMMANDS: Record<string, { run: Run; flags: readonly string[] }> = {
  // --unbuilt: a custom page's module, which a build writes, may be missing.
  "plugin validate": {
    run: (dir, flags) => validatePlugin(dir, { unbuilt: flags.has("--unbuilt") }),
    flags: ["--unbuilt"],
  },
  "theme check": { run: (dir) => checkTheme(dir), flags: [] },
};

/** Runs the CLI on `argv` (without node and the script) and returns the exit code. */
export function main(
  argv: readonly string[],
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): number {
  const [group, command, ...rest] = argv;
  const found = COMMANDS[`${group} ${command}`];
  const flags = new Set(rest.filter((arg) => arg.startsWith("--")));
  const dirs = rest.filter((arg) => !arg.startsWith("--"));
  if (!found || dirs.length === 0 || [...flags].some((flag) => !found.flags.includes(flag))) {
    err(USAGE);
    return 2;
  }
  const run = (dir: string) => found.run(dir, flags);
  let failed = false;
  for (const dir of dirs) {
    const problems = run(dir);
    if (problems.length === 0) {
      out(`${dir}: valid`);
      continue;
    }
    failed = true;
    for (const { field, message } of problems) err(`${dir}: ${field}: ${message}`);
  }
  return failed ? 1 : 0;
}
