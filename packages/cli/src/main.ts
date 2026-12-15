import { validatePlugin } from "./validate.ts";

const USAGE = "usage: tansu plugin validate <dir> [<dir>…]";

/** Runs the CLI on `argv` (without node and the script) and returns the exit code. */
export function main(
  argv: readonly string[],
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): number {
  const [group, command, ...dirs] = argv;
  if (group !== "plugin" || command !== "validate" || dirs.length === 0) {
    err(USAGE);
    return 2;
  }
  let failed = false;
  for (const dir of dirs) {
    const problems = validatePlugin(dir);
    if (problems.length === 0) {
      out(`${dir}: valid`);
      continue;
    }
    failed = true;
    for (const { field, message } of problems) err(`${dir}: ${field}: ${message}`);
  }
  return failed ? 1 : 0;
}
