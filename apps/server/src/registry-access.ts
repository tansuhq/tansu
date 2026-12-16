import { readFileSync } from "node:fs";
import { setGlobalProxyFromEnv } from "node:http";
import { isRegistryName } from "@tansuhq/core";

// What the server needs to reach the plugin registry (M2-06): the proxy
// from the environment, and the verified.json shipped with this build.

const PROXY_VARIABLES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] as const;

/**
 * Makes `fetch` follow HTTPS_PROXY, HTTP_PROXY and NO_PROXY (either case),
 * as npm already does for the installs it runs. Without a proxy variable it
 * changes nothing. Returns the function that undoes it.
 */
export function useEnvironmentProxy(env: NodeJS.ProcessEnv = process.env): () => void {
  if (!PROXY_VARIABLES.some((name) => env[name])) return () => {};
  return setGlobalProxyFromEnv(env);
}

/**
 * The package names in verified.json, `{ "packages": ["name", ...] }`. A
 * build without the file verifies nothing; a malformed file is logged and
 * verifies nothing; a malformed name is skipped.
 */
export function readVerified(path: string, log: (line: string) => void): ReadonlySet<string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return new Set();
  }
  let packages: unknown;
  try {
    packages = (JSON.parse(text) as { packages?: unknown } | null)?.packages;
  } catch {
    packages = undefined;
  }
  if (!Array.isArray(packages)) {
    log(JSON.stringify({ level: "warn", message: "verified.json is malformed; no plugin is marked verified" }));
    return new Set();
  }
  return new Set(packages.filter((name): name is string => typeof name === "string" && isRegistryName(name)));
}
