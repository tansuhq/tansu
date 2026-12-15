import { readFileSync } from "node:fs";
import { type Config, configFromEnvironment, type Environment } from "@tansuhq/core";

type Io = { warn: (line: string) => void; exit: (code: number) => never };

const processIo: Io = {
  warn: (line) => console.error(line),
  exit: (code) => process.exit(code),
};

/**
 * Boot step 1 (docs/architecture/overview.md): reads the configuration from
 * the environment and the files behind *_FILE variables. Prints warnings;
 * on any error prints them all, naming variables only, and exits with 1.
 */
export function loadConfigOrExit(env: Environment = process.env, io: Io = processIo): Config {
  const result = configFromEnvironment(env, (path) => readFileSync(path, "utf8"));
  for (const warning of result.warnings) io.warn(`config: ${warning}`);
  if (result.ok) return result.config;
  for (const error of result.errors) io.warn(`config: ${error}`);
  io.warn("config: invalid configuration, exiting");
  return io.exit(1);
}
