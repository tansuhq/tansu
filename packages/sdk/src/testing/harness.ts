import { AsyncLocalStorage } from "node:async_hooks";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Answer, CONTRACTS, type ContractDefinition, firstAnswer, validatingClient } from "@tansuhq/contracts";
import { drizzle } from "drizzle-orm/node-sqlite";
import { Hono, type MiddlewareHandler } from "hono";
import semver from "semver";
import { type CheckedCadence, checkCadence, checkJobName, nextRun } from "../cadence.ts";
import { type ConfigSchema, checkConfigSchema } from "../config-schema.ts";
import { validateConfig } from "../config-values.ts";
import {
  type ExportHandler,
  type ImportHandler,
  type ImportResult,
  type PluginExport,
  runExport,
  runImport,
} from "../data-export.ts";
import type {
  ContractChanged,
  HostApi,
  HostEvents,
  Instance,
  Job,
  Logger,
  McpTool,
  PluginDefinition,
  Role,
  RouteEnv,
  RouteUser,
} from "../host-api.ts";
import { createHttpClient } from "../http.ts";
import { type PluginManifest, PluginManifestSchema } from "../manifest.ts";
import { checkTool, runTool, type ToolOutcome } from "../mcp.ts";
import { hasRole } from "../roles.ts";
import { isolateTransactions, runTransaction } from "../transaction.ts";

// @tansuhq/sdk/testing (docs/plugin-api.md, Testing a plugin): runs one
// plugin's setup against an in-memory SQLite with its migrations applied, a
// fixed clock, a fake instance and fake providers for the contracts it needs.
// The SDK is MIT and cannot import the core (ADR 0014), so this is a small
// host of its own that follows the core's rules; the core's tests hold the
// real one. It may import node:*: the portability gate (M1-17) excludes it.

export const TEST_INSTANCE: Instance = Object.freeze({
  baseCurrency: "EUR",
  currencyExponent: 2,
  numberLocale: "en-US",
  timeZone: "UTC",
  language: "en",
});
export const TEST_NOW = "2030-01-15T09:30:00.000Z";
/** The user a request runs as unless the test says otherwise. */
export const TEST_USER: RouteUser = Object.freeze({ id: 1, role: "admin" });

const SETUP_TIMEOUT_MS = 10_000;
const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

type Implementation = Record<string, (input: never) => unknown>;

export type HarnessOptions = {
  /** The plugin's package root: the manifest comes from its package.json, the migrations from its `migrations` dir. */
  dir: string;
  /** The plugin's default export. */
  plugin: PluginDefinition;
  config?: Record<string, unknown>;
  instance?: Partial<Instance>;
  /** The fixed time the clock starts at; `TEST_NOW` by default. */
  now?: Date | string;
  /** Fake providers, by contract id: every `requires` needs one, an `optional` may have one. */
  providers?: Record<string, Implementation>;
  /** The contracts the harness knows; defaults to @tansuhq/contracts' registry. */
  contracts?: ReadonlyMap<string, ContractDefinition>;
  /** Backs `api.http.fetch`; without it every call rejects, so a test never reaches the network. */
  fetch?: typeof fetch;
  setupTimeoutMs?: number;
};

export type HarnessRequestInit = RequestInit & {
  /** Who makes the request; `null` for nobody signed in. `TEST_USER`, an admin, by default. */
  user?: RouteUser | null;
};

export type Harness = {
  manifest: PluginManifest;
  /** The api the plugin's setup received. */
  api: HostApi;
  db: HostApi["db"];
  /** Raw SQL on the same database, for arranging and asserting. */
  sql: { exec(script: string): void; all(query: string, ...params: (string | number | null)[]): unknown[] };
  clock: { set(to: Date | string): void; advance(ms: number): void };
  /** Calls one of the plugin's routes: `request("/goals")` is `/api/p/<id>/goals` on a server. */
  request(path: string, init?: HarnessRequestInit): Promise<Response>;
  /** A client for a contract the plugin provides, validated like a consumer's: for conformance suites (rule 20). */
  provided(contractId: string): unknown;
  /** Delivers an event to the plugin's listeners and waits for them. */
  dispatch<E extends keyof HostEvents>(event: E, payload: HostEvents[E]): Promise<void>;
  /** Every `contract.changed` the plugin emitted, in order. */
  emitted: ContractChanged[];
  /** Every line the plugin logged, parsed. */
  logs: Record<string, unknown>[];
  /** The plugin's jobs, with their cadences checked as the server checks them. */
  schedules: ScheduledJob[];
  mcpTools: McpTool[];
  /** Runs the MCP tool registered as `name` (no prefix), its input and its answer checked as the server checks them. */
  runTool(name: string, input?: unknown): Promise<ToolOutcome>;
  /** Runs the job named `name` at the clock's time, as the server's scheduler would. */
  runJob(name: string): Promise<void>;
  /** The plugin's export, as the instance's export zip holds it; throws when it registered none. */
  runExport(): Promise<PluginExport>;
  /** Hands `data` to the plugin's import, checked as the server checks an upload. */
  runImport(data: unknown): Promise<ImportResult>;
  /** When the server would next run `name`, from the clock's time, in the instance's time zone. */
  nextRun(name: string): Date;
  /** Aborts `api.signal` and closes the database. */
  close(): void;
};

export type ScheduledJob = { name: string; cadence: CheckedCadence; job: Job };

async function readManifest(dir: string): Promise<PluginManifest> {
  let packageJson: { tansu?: unknown; engines?: { tansu?: unknown } };
  try {
    packageJson = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  } catch (error) {
    throw new Error(`harness: cannot read ${join(dir, "package.json")}`, { cause: error });
  }
  // The loader refuses a plugin without it, so the harness does too (M2-28).
  const engine = packageJson.engines?.tansu;
  if (typeof engine !== "string" || semver.validRange(engine) === null)
    throw new Error("harness: engines.tansu is missing or not a semver range");
  return PluginManifestSchema.parse(packageJson.tansu);
}

/** Checks settings as the server does before it stores them: against config.schema.json, or empty without one. */
async function settingsCheck(dir: string, manifest: PluginManifest): Promise<(config: unknown) => void> {
  const id = manifest.id;
  if (!manifest.configSchema)
    return (config) => {
      if (config !== undefined && Object.keys(config as object).length > 0)
        throw new Error(`harness: ${id} has settings but declares no configSchema`);
    };
  const schema: unknown = JSON.parse(await readFile(join(dir, manifest.configSchema), "utf8"));
  const problems = checkConfigSchema(schema);
  if (problems.length > 0)
    throw new Error(`harness: ${manifest.configSchema}: ${problems.map((p) => `${p.path}: ${p.message}`).join("; ")}`);
  return (config) => {
    const errors = Object.entries(validateConfig(schema as ConfigSchema, config ?? {}));
    if (errors.length > 0)
      throw new Error(
        `harness: ${id} settings are not valid: ${errors.map(([field, key]) => `${field || "(root)"} (${key})`).join(", ")}`,
      );
  };
}

async function readMigrations(dir: string, manifest: PluginManifest): Promise<string[]> {
  if (!manifest.migrations) return [];
  const folder = join(dir, manifest.migrations);
  const names = (await readdir(folder)).filter((name) => MIGRATION_FILE.test(name)).sort();
  return Promise.all(names.map((name) => readFile(join(folder, name), "utf8")));
}

export async function createHarness(options: HarnessOptions): Promise<Harness> {
  const manifest = await readManifest(options.dir);
  const id = manifest.id;
  const known = options.contracts ?? CONTRACTS;
  const fakes = options.providers ?? {};
  const contractOf = (contractId: string) => {
    const contract = known.get(contractId);
    if (!contract) throw new Error(`harness: ${id} declares the unknown contract ${contractId}`);
    return contract;
  };
  for (const contractId of [...(manifest.provides ?? []), ...(manifest.requires ?? []), ...(manifest.optional ?? [])])
    contractOf(contractId);
  const own = (manifest.provides ?? []).find(
    (contractId) => manifest.optional?.includes(contractId) && contractOf(contractId).cardinality === "single",
  );
  if (own) throw new Error(`harness: ${own} has a single provider: it cannot be in both provides and optional`);
  const missing = (manifest.requires ?? []).filter((contractId) => !fakes[contractId]);
  if (missing.length > 0) throw new Error(`harness: ${id} requires ${missing.join(", ")}: pass a fake provider`);

  const client = new DatabaseSync(":memory:");
  client.exec("PRAGMA foreign_keys = ON;");
  try {
    for (const script of await readMigrations(options.dir, manifest)) client.exec(`BEGIN; ${script}\nCOMMIT;`);
  } catch (error) {
    client.close();
    throw error;
  }
  const db = drizzle({ client }) as unknown as HostApi["db"];
  isolateTransactions(db, new AsyncLocalStorage());

  let now = new Date(options.now ?? TEST_NOW);
  const instance = Object.freeze({ ...TEST_INSTANCE, ...options.instance });
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: instance.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const today = () => {
    const parts = Object.fromEntries(day.formatToParts(now).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };

  const logs: Record<string, unknown>[] = [];
  const write =
    (level: keyof Logger) =>
    (message: string, fields: Record<string, unknown> = {}) => {
      logs.push(JSON.parse(JSON.stringify({ level, plugin: id, message, ...fields })));
    };

  const controller = new AbortController();
  const checkSettings = await settingsCheck(options.dir, manifest);
  checkSettings(options.config);
  let config: Readonly<Record<string, unknown>> = Object.freeze({ ...options.config });
  let open = true;
  let set = false;
  const routes: ((app: Hono<RouteEnv>) => void)[] = [];
  const schedules: ScheduledJob[] = [];
  const mcpTools: McpTool[] = [];
  let exporter: ExportHandler | null = null;
  let importer: ImportHandler | null = null;
  const listeners: { [E in keyof HostEvents]: ((payload: HostEvents[E]) => unknown)[] } = {
    "contract.changed": [],
    "config.changed": [],
  };
  const provided = new Map<string, Implementation>();
  const emitted: ContractChanged[] = [];

  const during =
    <A extends unknown[]>(method: string, register: (...args: A) => void) =>
    (...args: A) => {
      if (!open) throw new Error(`${id}: api.${method} is only available during setup`);
      register(...args);
    };
  const declares = (list: "provides" | "requires" | "optional", contractId: string) =>
    (manifest[list] ?? []).includes(contractId);

  const scheduled = (name: string) => {
    const job = schedules.find((s) => s.name === name);
    if (!job)
      throw new Error(`${id}: no job ${name}; it scheduled ${schedules.map((s) => s.name).join(", ") || "none"}`);
    return job;
  };

  const logger = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
  const api: HostApi = {
    provide: during("provide", (contractId, implementation) => {
      if (!declares("provides", contractId)) throw new Error(`${id}: ${contractId} is not in provides`);
      provided.set(contractId, implementation as Implementation);
    }),
    ingest: during("ingest", (contractId, implementation) => {
      if (!declares("provides", contractId)) throw new Error(`${id}: ${contractId} is not in provides`);
      provided.set(contractId, implementation as Implementation);
    }),
    routes: during("routes", (mount) => routes.push(mount)),
    schedule: during("schedule", (name, cadence, job) => {
      checkJobName(name);
      if (schedules.some((s) => s.name === name)) throw new Error(`${id}: job ${name} is scheduled twice`);
      if (typeof job !== "function") throw new TypeError(`${id}: job ${name} has no handler`);
      schedules.push({ name, cadence: checkCadence(cadence), job });
    }),
    mcpTool: during("mcpTool", (tool) => {
      checkTool(tool as McpTool, mcpTools);
      mcpTools.push(tool as McpTool);
    }),
    exportData: during("exportData", (handler) => {
      if (typeof handler !== "function") throw new TypeError(`${id}: exportData needs a handler`);
      if (exporter) throw new Error(`${id}: exportData is registered twice`);
      exporter = handler;
    }),
    importData: during("importData", (handler) => {
      if (typeof handler !== "function") throw new TypeError(`${id}: importData needs a handler`);
      if (importer) throw new Error(`${id}: importData is registered twice`);
      importer = handler;
    }),
    on: during("on", (event, listener) => {
      if (!(event in listeners)) throw new Error(`${id}: unknown event ${String(event)}`);
      (listeners[event] as unknown[]).push(listener);
    }),
    plugin: Object.freeze({ id, version: "0.0.0-test" }),
    db,
    transaction: (fn) => runTransaction(db, fn),
    get config() {
      return config;
    },
    contracts: {
      get(contractId) {
        if (!declares("requires", contractId) && !declares("optional", contractId))
          throw new Error(`${id}: does not declare ${contractId} in requires or optional`);
        const contract = contractOf(contractId);
        const fake = fakes[contractId];
        // A plugin that provides a multi contract is one of its providers.
        const providers = [
          ...(declares("provides", contractId)
            ? [validatingClient(contract, provided.get(contractId) as never, id)]
            : []),
          ...(fake ? [validatingClient(contract, fake as never, "test-provider")] : []),
        ];
        if (providers.length < 2) return providers[0] ?? null;
        if (contract.priority)
          return Object.freeze(
            Object.fromEntries(
              Object.keys(contract.methods).map((method) => [
                method,
                async (input: unknown) =>
                  // Each client already names its provider: keep that answer whole.
                  ((await firstAnswer([id, "test-provider"], async (index) => providers[index]?.[method]?.(input)))
                    ?.result as Answer<unknown> | undefined) ?? null,
              ]),
            ),
          );
        return Object.freeze(
          Object.fromEntries(
            Object.keys(contract.methods).map((method) => [
              method,
              async (input: unknown) =>
                (await Promise.all(providers.map((client) => client[method]?.(input) as Promise<unknown[]>))).flat(),
            ]),
          ),
        );
      },
    },
    emit(event, payload) {
      if (!set) throw new Error(`${id}: emit is available after setup`);
      if (event !== "contract.changed") throw new Error(`${id}: only contract.changed can be emitted`);
      if (!declares("provides", payload.contractId))
        throw new Error(`${id}: can only announce changes to contracts it provides, not ${payload.contractId}`);
      if (payload.months !== undefined && !payload.months.every((month) => MONTH.test(month)))
        throw new Error(`${id}: months must be YYYY-MM strings`);
      emitted.push(structuredClone(payload));
    },
    http: createHttpClient({
      fetch:
        options.fetch ??
        (async () => {
          throw new Error(`${id}: the harness has no network; pass the fetch option`);
        }),
      signal: controller.signal,
      logger,
    }),
    logger,
    // Locale files are checked by the i18n slice (M1-20); here a key is its own text.
    i18n: { t: (key) => key },
    instance,
    clock: { now: () => new Date(now), today, month: () => today().slice(0, 7) },
    signal: controller.signal,
  };
  Object.freeze(api);

  const timeoutMs = options.setupTimeoutMs ?? SETUP_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      options.plugin.setup(api),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${id}: setup did not finish within ${timeoutMs} ms`)), timeoutMs);
      }),
    ]);
  } catch (error) {
    client.close();
    throw error;
  } finally {
    clearTimeout(timer);
    open = false;
  }
  const unregistered = (manifest.provides ?? []).filter((contractId) => !provided.has(contractId));
  if (unregistered.length > 0) {
    client.close();
    throw new Error(`${id}: declares ${unregistered.join(", ")} in provides but did not register it`);
  }
  set = true;

  // GET and HEAD need viewer, everything else editor (docs/plugin-api.md, Routes).
  type Env = RouteEnv & { Bindings: { user: RouteUser | null } };
  const signIn: MiddlewareHandler<Env> = async (c, next) => {
    const user = c.env.user;
    if (!user) return c.json({ error: { code: "unauthenticated", message: "log in first" } }, 401);
    const needed: Role = ["GET", "HEAD"].includes(c.req.method) ? "viewer" : "editor";
    if (!hasRole(user.role, needed))
      return c.json({ error: { code: "forbidden", message: `this needs the ${needed} role` } }, 403);
    c.set("user", user);
    return next();
  };
  const plugin = new Hono<Env>();
  plugin.use(signIn);
  for (const mount of routes) mount(plugin as unknown as Hono<RouteEnv>);
  const base = `/api/p/${id}`;
  const app = new Hono<Env>().route(base, plugin);

  return {
    manifest,
    api,
    db,
    sql: {
      exec: (script) => client.exec(script),
      all: (query, ...params) => client.prepare(query).all(...params),
    },
    clock: {
      set: (to) => {
        now = new Date(to);
      },
      advance: (ms) => {
        now = new Date(now.getTime() + ms);
      },
    },
    request(path, init = {}) {
      if (!path.startsWith("/")) throw new Error(`harness: a route path must start with /, not ${path}`);
      const { user = TEST_USER, ...rest } = init;
      return Promise.resolve(app.request(`${base}${path}`, rest, { user }));
    },
    provided(contractId) {
      const implementation = provided.get(contractId);
      if (!implementation) throw new Error(`${id} does not provide ${contractId}`);
      return validatingClient(contractOf(contractId), implementation as never, id);
    },
    async dispatch(event, payload) {
      if (event === "config.changed") {
        const next = (payload as HostEvents["config.changed"]).config;
        checkSettings(next);
        config = Object.freeze({ ...next });
      }
      for (const listener of listeners[event] as ((payload: HostEvents[typeof event]) => unknown)[])
        await listener(payload);
    },
    emitted,
    logs,
    schedules,
    mcpTools,
    async runTool(name, input) {
      const tool = mcpTools.find((candidate) => candidate.name === name);
      if (!tool) throw new Error(`${id}: no MCP tool ${name}`);
      return runTool(tool, input, { signal: controller.signal });
    },
    async runJob(name) {
      await scheduled(name).job({ signal: controller.signal, now: new Date(now) });
    },
    nextRun: (name) => nextRun(scheduled(name).cadence, now, instance.timeZone),
    async runExport() {
      if (!exporter) throw new Error(`${id}: registered no exportData`);
      return runExport(exporter, { id, version: "0.0.0-test" }, { signal: controller.signal, now: new Date(now) });
    },
    async runImport(data) {
      if (!importer) throw new Error(`${id}: registered no importData`);
      return runImport(importer, id, data, { signal: controller.signal });
    },
    close() {
      controller.abort();
      client.close();
    },
  };
}
