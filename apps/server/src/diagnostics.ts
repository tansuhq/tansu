import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { discoverPlugins, openDatabase, readMigrations } from "@tansuhq/adapter-node";
import {
  type ApiEnv,
  adminExists,
  CORE_MIGRATIONS_OWNER,
  type Database,
  type DiscoveredPlugin,
  LOG_LEVELS,
  type LogLevel,
  type Migration,
  plugins as pluginsTable,
  readPluginConfigs,
  requireRole,
  sha256Hex,
  type VariableState,
} from "@tansuhq/core";
import type { PluginManifest } from "@tansuhq/sdk";
import { sql } from "drizzle-orm";
import type { Hono } from "hono";
import { listBackups } from "./backups.ts";
import { readConfigSchemas } from "./plugin-config.ts";
import { readSafeModeRecord } from "./plugin-tree.ts";
import { createRedactor, redactStoredSecrets } from "./redact.ts";
import { DATABASE_FILE } from "./restore.ts";

// The diagnostics bundle (ADR 0015): what somebody helping with a problem
// needs, in one JSON file that its owner can read and then share. The same
// builder answers GET /api/_tansu/diagnostics and the command an operator
// runs when the server does not start; it runs no plugin code.
//
// It is built by picking what may go in, never by cleaning what is there: no
// value of a setting, no user, no row of a plugin's table is ever read into
// it, and a log line keeps only the fields listed here. The tests put one of
// every field class through it, and its changes need a human merge.

/** Stands for a text the bundle does not carry. */
export const LEFT_OUT = "[left out]";
const RECENT_LINES = 200;

export type LogEntry = {
  time: string | null;
  level: LogLevel;
  message: string;
  fields: Record<string, string | number | boolean>;
};

export type Diagnostics = {
  /** This shape's version. */
  bundle: 1;
  createdAt: string;
  /** The running server, or the command beside it, which has no log to show. */
  from: "server" | "command";
  versions: { tansu: string; node: string; sqlite: string | null };
  platform: { os: string; arch: string };
  /** Each variable: unset, set, or set through its _FILE form. Never a value. */
  configuration: { variables: Record<string, VariableState>; problems: string[] };
  safeMode: { package: string; version: string; action: string; at: string } | null;
  database: { state: "open" | "missing" | "unreadable"; error: string | null; bytes: number | null };
  /** Whether an administrator exists. Null when the database does not say. */
  setUp: boolean | null;
  backups: { count: number; newest: string | null };
  plugins: {
    package: string;
    id: string | null;
    version: string | null;
    source: string;
    /** As the last boot that got that far left it; null when none has seen it. */
    state: string | null;
    reason: string | null;
    /** Each setting its schema declares: whether a value is stored. */
    settings: Record<string, "set" | "not set">;
  }[];
  migrations: {
    owner: string;
    applied: number;
    last: string | null;
    /** Shipped and not applied; applied and not shipped; applied with other contents. */
    pending: string[];
    unknown: string[];
    changed: string[];
  }[];
  /** The last lines of the log, oldest first; null from the command. */
  log: LogEntry[] | null;
};

const PATH = /(?:[A-Za-z]:\\|(?<![\w.])\/)[^\s'":,;()]+/g;
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"]+|[^\s@'"]+@[^\s@'"]+\.[^\s@'"]+|\b\d{1,3}(?:\.\d{1,3}){3}\b/gi;

/** Why a plugin is off, as the core wrote it: without addresses, paths, or the words of a plugin's own error. */
export function safeReason(reason: string): string {
  if (reason.startsWith("setup: ")) return `setup: ${LEFT_OUT}`;
  return reason.replace(ADDRESS, "[address]").replace(PATH, "[path]").slice(0, 500);
}

// The fields of the core's own lines that name a thing of Tansu or count
// something. A string has to look like an identifier, whatever its field.
const FIELDS = new Set([
  ...["plugin", "package", "version", "job", "contract", "tool", "kind", "state", "status", "method", "scope", "code"],
  ...["count", "attempt", "attempts", "timeoutMs"],
]);
const IDENTIFIER = /^[A-Za-z0-9@/_.:-]{1,120}$/;
const ERROR_NAME = /^[A-Za-z]{0,60}(?:Error|Exception)(?=$|:)/;

/** The kind of error a line names, from `{ name, code }` or from an error's text; never the text. */
function errorKind(error: unknown): string | null {
  if (typeof error === "string") return ERROR_NAME.exec(error)?.[0] ?? LEFT_OUT;
  if (typeof error !== "object" || error === null) return null;
  const { name, code } = error as { name?: unknown; code?: unknown };
  const parts = [name, code].filter((part) => typeof part === "string" || typeof part === "number").map(String);
  return parts.length > 0 && parts.every((part) => IDENTIFIER.test(part)) ? parts.join(" ") : LEFT_OUT;
}

export type LineSource = "core" | "standard plugin" | "installed plugin";

/** What the bundle keeps of one log line; null for a line that is not the log's. */
export function safeLogEntry(line: string, source: LineSource): LogEntry | null {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof record !== "object" || record === null) return null;
  const { time, level, message, error, reason } = record;
  const fields: LogEntry["fields"] = {};
  for (const [key, value] of Object.entries(record)) {
    // Of a plugin's own line, only who wrote it: the other fields are its data.
    if (source === "core" ? !FIELDS.has(key) : key !== "plugin") continue;
    if (typeof value === "boolean" || typeof value === "number") fields[key] = value;
    else if (typeof value === "string") fields[key] = IDENTIFIER.test(value) ? value : LEFT_OUT;
  }
  const kind = errorKind(error);
  if (kind !== null) fields.error = kind;
  if (source === "core" && typeof reason === "string") fields.reason = safeReason(reason);
  return {
    time: typeof time === "string" && !Number.isNaN(Date.parse(time)) ? new Date(time).toISOString() : null,
    level: (LOG_LEVELS as readonly unknown[]).includes(level) ? (level as LogLevel) : "info",
    // Ours are constants (rule 29). Nobody checked what somebody else's plugin writes.
    message: source === "installed plugin" ? LEFT_OUT : safeReason(String(message ?? "")),
    fields,
  };
}

export type RecentLog = { add(line: string, source: LineSource): void; entries(): LogEntry[] };

/** The last lines the log wrote, kept in memory as the bundle would show them. */
export function createRecentLog(size: number = RECENT_LINES): RecentLog {
  const kept: LogEntry[] = [];
  return {
    add(line, source) {
      const entry = safeLogEntry(line, source);
      if (entry === null) return;
      kept.push(entry);
      if (kept.length > size) kept.shift();
    },
    entries: () => [...kept],
  };
}

/** SQLite's or Node's code for an error, or its class: an error's text can quote a path or a row. */
function codeOf(error: unknown): string {
  const { errcode, code, name } = (error ?? {}) as { errcode?: unknown; code?: unknown; name?: unknown };
  if (typeof errcode === "number") return `SQLite ${errcode}`;
  return typeof code === "string" && IDENTIFIER.test(code) ? code : typeof name === "string" ? name : "unknown";
}

const manifestOf = ({ packageJson }: DiscoveredPlugin) => packageJson.tansu as PluginManifest | undefined;
const textOf = (value: unknown): string | null => (typeof value === "string" ? value : null);

type Shipped = { owner: string; migrations: readonly Migration[] };

/** The migrations each package holds; a package whose files cannot be read has none to compare. */
function shippedMigrations(coreMigrations: string, discovered: readonly DiscoveredPlugin[]): Shipped[] {
  const sets: Shipped[] = [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrations) }];
  for (const plugin of discovered) {
    const { id, migrations } = manifestOf(plugin) ?? {};
    if (typeof id !== "string" || typeof migrations !== "string") continue;
    try {
      sets.push({ owner: id, migrations: plugin.readMigrations(migrations) });
    } catch {
      // The loader's reason for refusing the plugin says it.
    }
  }
  return sets;
}

type AppliedRow = { plugin_id: string; migration_id: string; checksum: string };

async function migrationState(rows: readonly AppliedRow[], shipped: readonly Shipped[]) {
  const sets = new Map(shipped.map((set) => [set.owner, set.migrations]));
  const owners = new Set([...sets.keys(), ...rows.map((row) => row.plugin_id)]);
  const state: Diagnostics["migrations"] = [];
  for (const owner of owners) {
    const applied = rows.filter((row) => row.plugin_id === owner);
    const ids = applied.map((row) => row.migration_id).sort();
    const migrations = sets.get(owner);
    const changed: string[] = [];
    for (const { id, sql: text } of migrations ?? []) {
      const row = applied.find((candidate) => candidate.migration_id === id);
      if (row && row.checksum !== (await sha256Hex(text))) changed.push(id);
    }
    state.push({
      owner,
      applied: ids.length,
      last: ids.at(-1) ?? null,
      pending: (migrations ?? []).filter(({ id }) => !ids.includes(id)).map(({ id }) => id),
      // An owner that is not installed any more has nothing to compare with.
      unknown: migrations ? ids.filter((id) => !migrations.some((migration) => migration.id === id)) : [],
      changed,
    });
  }
  return state;
}

export type DiagnosticsOptions = {
  from: Diagnostics["from"];
  dataDir: string;
  coreVersion: string;
  coreMigrations: string;
  standardPluginsDir: string | undefined;
  configuration: Diagnostics["configuration"];
  /** The server's own connection; the command opens the file itself. */
  db?: Database;
  log?: () => LogEntry[];
  now?: () => Date;
};

export async function buildDiagnostics(options: DiagnosticsOptions): Promise<Diagnostics> {
  const { dataDir } = options;
  const file = join(dataDir, DATABASE_FILE);
  const discovered = discoverPlugins({
    standardDir: options.standardPluginsDir,
    installedDir: join(dataDir, "plugins"),
  });
  const schemas = readConfigSchemas(
    discovered.flatMap((plugin) => {
      const manifest = manifestOf(plugin);
      return typeof manifest?.id === "string" && typeof manifest.configSchema === "string"
        ? [{ id: manifest.id, dir: plugin.location, manifest }]
        : [];
    }),
    () => {},
  );

  const database: Diagnostics["database"] = { state: "missing", error: null, bytes: null };
  let sqlite: string | null = null;
  let setUp: boolean | null = null;
  let recorded: (typeof pluginsTable.$inferSelect)[] = [];
  let configs: ReadonlyMap<string, unknown> = new Map();
  let applied: AppliedRow[] = [];
  let opened: ReturnType<typeof openDatabase> | null = null;
  // Opening a file that is not there would create it.
  if (existsSync(file)) {
    // The latest writes sit beside the file until SQLite folds them in.
    database.bytes = [file, `${file}-wal`].reduce(
      (sum, path) => sum + (statSync(path, { throwIfNoEntry: false })?.size ?? 0),
      0,
    );
    try {
      if (!options.db) opened = openDatabase(file);
      const db = options.db ?? (opened as ReturnType<typeof openDatabase>).db;
      sqlite = (await db.all<{ version: string }>(sql`SELECT sqlite_version() AS version`))[0]?.version ?? null;
      applied = await db.all<AppliedRow>(sql`SELECT plugin_id, migration_id, checksum FROM _tansu_migrations`);
      setUp = await adminExists(db);
      recorded = await db.select().from(pluginsTable);
      configs = await readPluginConfigs(db);
      database.state = "open";
    } catch (error) {
      database.state = "unreadable";
      database.error = codeOf(error);
    } finally {
      await opened?.close();
    }
  }

  const backups = listBackups(join(dataDir, "backups"));
  const safe = readSafeModeRecord(join(dataDir, "plugins"));
  const byPackage = new Map(recorded.map((row) => [row.packageName, row]));
  const bundle: Diagnostics = {
    bundle: 1,
    createdAt: (options.now ?? (() => new Date()))().toISOString(),
    from: options.from,
    versions: { tansu: options.coreVersion, node: process.version, sqlite },
    platform: { os: process.platform, arch: process.arch },
    configuration: options.configuration,
    safeMode: safe ? { package: safe.package, version: safe.version, action: safe.action, at: safe.at } : null,
    database,
    setUp,
    backups: { count: backups.length, newest: backups[0]?.at ?? null },
    plugins: discovered.map((plugin) => {
      const id = textOf(manifestOf(plugin)?.id);
      const name = textOf(plugin.packageJson.name) ?? LEFT_OUT;
      const row = byPackage.get(name);
      const entry = id === null ? undefined : schemas.get(id);
      const stored = ((id === null ? undefined : configs.get(id)) ?? {}) as Record<string, unknown>;
      return {
        package: name,
        id,
        version: textOf(plugin.packageJson.version),
        source: plugin.source,
        state: row?.state ?? null,
        reason: row?.reason ? safeReason(row.reason) : null,
        settings: Object.fromEntries(
          Object.keys(entry?.ok ? entry.schema.properties : {}).map((field) => [
            field,
            Object.hasOwn(stored, field) ? "set" : "not set",
          ]),
        ),
      };
    }),
    migrations: await migrationState(applied, shippedMigrations(options.coreMigrations, discovered)),
    log: options.log?.() ?? null,
  };

  // Last, whatever was picked: no stored secret leaves in any of it.
  const redactor = createRedactor();
  redactStoredSecrets(redactor, schemas, configs);
  return JSON.parse(redactor.redact(JSON.stringify(bundle))) as Diagnostics;
}

/** GET /_tansu/diagnostics, admin only: the bundle, read or saved by the browser. */
export function diagnosticsRoutes(api: Hono<ApiEnv>, build: () => Promise<Diagnostics>): void {
  api.get("/_tansu/diagnostics", requireRole("admin"), async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await build());
  });
}
