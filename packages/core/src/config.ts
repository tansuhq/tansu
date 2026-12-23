import { z } from "zod";
import { parseCidr } from "./auth/cidr.ts";

// Configuration from TANSU_* environment variables (ADR 0016). Portable: the
// server reads process.env and the files behind *_FILE variables and hands
// the plain record in. Errors and warnings name variables, never values,
// because some values are secrets. docs/operations.md lists every variable.

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type Config = {
  port: number;
  dataDir: string;
  /** Origin plus optional path, without a trailing slash; null when unset. */
  publicUrl: string | null;
  logLevel: LogLevel;
  /** The registry plugins install from: an http(s) URL ending in a slash. */
  npmRegistry: string;
  /**
   * The trusted-header mode (ADR 0011): the header an authenticating proxy
   * sets to the username, lower case, and the CIDRs it may come from; null when off.
   */
  trustedHeader: { header: string; proxies: string[] } | null;
  /** The proxies whose X-Forwarded-For names the visitor, for the limit on failed logins; empty when none is listed. */
  trustedProxies: string[];
  /** What the first visitor must type to become the administrator; null asks for nothing. */
  setupCode: string | null;
  /** A second folder that gets a copy of each backup, outside the data directory; null when unset. */
  backupCopyDir: string | null;
  /** Safe mode (docs/plugin-api.md): the core and the standard plugins only. */
  safeMode: boolean;
  /** The daily update check (ADR 0015); off with TANSU_UPDATE_CHECK=false. */
  updateCheck: boolean;
};

export type Environment = Record<string, string | undefined>;
export type ConfigResult =
  { ok: true; config: Config; warnings: string[] } | { ok: false; errors: string[]; warnings: string[] };

const port = z
  .string()
  .regex(/^\d{1,5}$/)
  .transform(Number)
  .refine((value) => value >= 1 && value <= 65535);

const absolutePath = z.string().refine((value) => value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value));

/** The parts of an absolute path, with `.` and `..` resolved. */
function segments(path: string): string[] {
  const parts: string[] = [];
  for (const part of path.split(/[\\/]/)) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return parts;
}

/** Whether two folders are the same, or one holds the other. */
function overlap(a: string, b: string): boolean {
  const [short = [], long = []] = [segments(a), segments(b)].sort((x, y) => x.length - y.length);
  return short.every((part, i) => part === long[i]);
}

const publicUrl = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: "custom" });
    return z.NEVER;
  }
  const plain = (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  // URL drops an empty "?" or "#", so look at the input for those.
  if (!plain || url.search || url.hash || /[?#]/.test(value)) {
    ctx.addIssue({ code: "custom" });
    return z.NEVER;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
});

// A registry is a base URL: npm appends package names to it.
const registryUrl = publicUrl.transform((value) => `${value}/`);

// An HTTP header name (RFC 9110 token, letters, digits and hyphens here),
// compared in lower case as Hono does.
const headerName = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,64}$/)
  .transform((value) => value.toLowerCase());

// A comma-separated list of CIDRs; a bare address is that one host.
const cidrList = z.string().transform((value, ctx) => {
  const cidrs = value.split(",").map((part) => parseCidr(part));
  if (cidrs.length === 0 || cidrs.some((cidr) => cidr === null)) {
    ctx.addIssue({ code: "custom" });
    return z.NEVER;
  }
  return cidrs.map((cidr) => cidr?.text ?? "");
});

// Each variable: its schema, the message when the value is invalid, and the
// default when it is unset or empty.
const VARIABLES = {
  TANSU_PORT: { schema: port, message: "must be a whole number from 1 to 65535", fallback: 7070 },
  TANSU_DATA_DIR: { schema: absolutePath, message: "must be an absolute path", fallback: "/data" },
  TANSU_PUBLIC_URL: {
    schema: publicUrl,
    message: "must be an http or https URL without credentials, query or fragment",
    fallback: null,
  },
  TANSU_LOG_LEVEL: {
    schema: z.enum(LOG_LEVELS),
    message: `must be one of ${LOG_LEVELS.join(", ")}`,
    fallback: "info",
  },
  TANSU_NPM_REGISTRY: {
    schema: registryUrl,
    message: "must be an http or https URL without credentials, query or fragment",
    fallback: "https://registry.npmjs.org/",
  },
  TANSU_TRUSTED_HEADER: {
    schema: headerName,
    message: "must be an HTTP header name: letters, digits and hyphens",
    fallback: null,
  },
  TANSU_TRUSTED_PROXIES: {
    schema: cidrList,
    message: "must be a comma-separated list of IPv4 or IPv6 addresses or CIDR ranges",
    fallback: null,
  },
  TANSU_SETUP_CODE: {
    schema: z.string().min(8).max(256),
    message: "must have 8 to 256 characters",
    fallback: null,
  },
  TANSU_BACKUP_COPY_DIR: { schema: absolutePath, message: "must be an absolute path", fallback: null },
  TANSU_SAFE_MODE: {
    schema: z.enum(["0", "1"]).transform((value) => value === "1"),
    message: "must be 0 or 1",
    fallback: false,
  },
  TANSU_UPDATE_CHECK: {
    schema: z.enum(["true", "false"]).transform((value) => value === "true"),
    message: "must be true or false",
    fallback: true,
  },
} as const;

type Name = keyof typeof VARIABLES;
const NAMES = Object.keys(VARIABLES) as Name[];
const isKnown = (name: string): name is Name => name in VARIABLES;

export type VariableState = "unset" | "set" | "file";

/** How each known variable was given, never its value: for the diagnostics bundle. */
export function variableStates(env: Environment): Record<string, VariableState> {
  const given = (name: string) => env[name] !== undefined && env[name] !== "";
  return Object.fromEntries(
    NAMES.map((name) => [name, given(name) ? "set" : given(`${name}_FILE`) ? "file" : "unset"]),
  );
}

/**
 * Replaces each `TANSU_X_FILE` of a known variable with `TANSU_X`, read
 * through `readFile` with one trailing newline trimmed. Setting both forms
 * is an error. `_FILE` forms of unknown names are left for the warning.
 */
export function resolveFileVariables(
  env: Environment,
  readFile: (path: string) => string,
): { env: Environment; errors: string[] } {
  const out: Environment = { ...env };
  const errors: string[] = [];
  for (const name of NAMES) {
    const fileName = `${name}_FILE`;
    const path = env[fileName];
    if (path === undefined || path === "") continue;
    delete out[fileName];
    if (env[name] !== undefined && env[name] !== "") {
      errors.push(`${name} and ${fileName} are both set: set only one`);
      continue;
    }
    try {
      out[name] = readFile(path).replace(/\r?\n$/, "");
    } catch {
      errors.push(`${fileName}: the file cannot be read`);
    }
  }
  return { env: out, errors };
}

/** Validates the known variables and warns about unknown `TANSU_*` names. */
export function parseConfig(env: Environment): ConfigResult {
  const warnings = Object.keys(env)
    .filter((name) => name.startsWith("TANSU_") && !isKnown(name))
    .sort()
    .map((name) => `${name} is not a known variable and is ignored`);
  const errors: string[] = [];
  const values: Record<string, unknown> = {};
  for (const name of NAMES) {
    const { schema, message, fallback } = VARIABLES[name];
    const raw = env[name];
    if (raw === undefined || raw === "") {
      values[name] = fallback;
      continue;
    }
    const parsed = schema.safeParse(raw);
    if (parsed.success) values[name] = parsed.data;
    else errors.push(`${name}: ${message}`);
  }
  const header = values.TANSU_TRUSTED_HEADER as string | null;
  const proxies = values.TANSU_TRUSTED_PROXIES as string[] | null;
  if (header !== null && proxies === null && !errors.some((e) => e.startsWith("TANSU_TRUSTED_PROXIES")))
    errors.push("TANSU_TRUSTED_HEADER is set without TANSU_TRUSTED_PROXIES: list the proxies that may send it");
  const copyDir = values.TANSU_BACKUP_COPY_DIR as string | null | undefined;
  if (copyDir && values.TANSU_DATA_DIR && overlap(copyDir, values.TANSU_DATA_DIR as string))
    errors.push("TANSU_BACKUP_COPY_DIR must be outside TANSU_DATA_DIR, and not a parent of it");
  if (errors.length) return { ok: false, errors, warnings };
  return {
    ok: true,
    config: {
      port: values.TANSU_PORT as number,
      dataDir: values.TANSU_DATA_DIR as string,
      publicUrl: values.TANSU_PUBLIC_URL as string | null,
      logLevel: values.TANSU_LOG_LEVEL as LogLevel,
      npmRegistry: values.TANSU_NPM_REGISTRY as string,
      trustedHeader: header !== null && proxies !== null ? { header, proxies } : null,
      trustedProxies: proxies ?? [],
      setupCode: values.TANSU_SETUP_CODE as string | null,
      backupCopyDir: values.TANSU_BACKUP_COPY_DIR as string | null,
      safeMode: values.TANSU_SAFE_MODE as boolean,
      updateCheck: values.TANSU_UPDATE_CHECK as boolean,
    },
    warnings,
  };
}

/** `resolveFileVariables`, then `parseConfig`, with both sets of errors. */
export function configFromEnvironment(env: Environment, readFile: (path: string) => string): ConfigResult {
  const files = resolveFileVariables(env, readFile);
  const result = parseConfig(files.env);
  if (!files.errors.length) return result;
  return { ok: false, errors: [...files.errors, ...(result.ok ? [] : result.errors)], warnings: result.warnings };
}
