import {
  type CheckedCadence,
  type ContractChanged,
  checkCadence,
  checkJobName,
  checkTool,
  createHttpClient,
  type ExportHandler,
  type HostApi,
  type ImportHandler,
  type Instance,
  type Job,
  type Logger,
  type McpTool,
  type PluginManifest,
  type RouteEnv,
  runTransaction,
} from "@tansuhq/sdk";
import type { Hono } from "hono";
import type { Database } from "../database.ts";
import { createLogger } from "../logger.ts";
import type { ContractBroker } from "./contracts.ts";

// The `api` a plugin's setup receives, scoped to that plugin. Contracts and
// contract.changed go through the broker (M1-14); http is the SDK's client
// (createHttpClient), the same the harness builds; i18n arrives with its
// slice and says so when called.

export class RegistrationClosedError extends Error {
  constructor(pluginId: string, method: string) {
    super(`${pluginId}: api.${method} is only available during setup`);
    this.name = "RegistrationClosedError";
  }
}

/** `api.logger`: JSON lines tagged with the plugin, redacted (rule 29); the process's log sink filters and stamps them. */
export function pluginLogger(pluginId: string, sink: (line: string) => void): Logger {
  const { debug, info, warn, error } = createLogger({ write: sink, level: "debug", fields: { plugin: pluginId } });
  return { debug, info, warn, error };
}

/** `now`, `today` and `month` in the instance's time zone, read on each call when it is a function. */
export function instanceClock(timeZone: string | (() => string), now: () => Date = () => new Date()) {
  const zone = typeof timeZone === "function" ? timeZone : () => timeZone;
  const formats = new Map<string, Intl.DateTimeFormat>();
  const formatFor = (name: string) => {
    let format = formats.get(name);
    if (!format) {
      format = new Intl.DateTimeFormat("en-CA", { timeZone: name, year: "numeric", month: "2-digit", day: "2-digit" });
      formats.set(name, format);
    }
    return format;
  };
  const today = () => {
    const parts = Object.fromEntries(
      formatFor(zone())
        .formatToParts(now())
        .map((part) => [part.type, part.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  return { now, today, month: () => today().slice(0, 7) };
}

export type Registrations = {
  routes: ((app: Hono<RouteEnv>) => void)[];
  schedules: { name: string; cadence: CheckedCadence; job: Job }[];
  mcpTools: McpTool[];
  listeners: { event: string; listener: (payload: never) => unknown }[];
  providers: { contractId: string; implementation: unknown }[];
  ingestors: { contractId: string; implementation: unknown }[];
  exporter: ExportHandler | null;
  importer: ImportHandler | null;
};

export type HostApiHandle = {
  api: HostApi;
  registrations: Registrations;
  close: () => void;
  /** Replaces what `api.config` returns; the caller fires config.changed. */
  setConfig: (config: Readonly<Record<string, unknown>>) => void;
  /** Replaces what `api.instance` returns and the time zone `api.clock` uses. */
  setInstance: (instance: Instance) => void;
};

export function createHostApi(options: {
  plugin: { id: string; version: string };
  source: "standard" | "installed";
  manifest: PluginManifest;
  broker: ContractBroker;
  db: Database;
  config: Readonly<Record<string, unknown>>;
  instance: Instance;
  now: () => Date;
  log: (line: string) => void;
  signal: AbortSignal;
  /** The transport behind `api.http.fetch`; the platform's fetch when absent. */
  fetch?: typeof fetch;
}): HostApiHandle {
  const id = options.plugin.id;
  const { broker, manifest, source } = options;
  let config = Object.freeze({ ...options.config });
  let instance: Instance = Object.freeze({ ...options.instance });
  const self = { id, source, manifest };
  const logger = pluginLogger(id, options.log);
  let open = true;
  const registrations: Registrations = {
    routes: [],
    schedules: [],
    mcpTools: [],
    listeners: [],
    providers: [],
    ingestors: [],
    exporter: null,
    importer: null,
  };
  const during =
    <A extends unknown[]>(method: string, register: (...args: A) => void) =>
    (...args: A) => {
      if (!open) throw new RegistrationClosedError(id, method);
      register(...args);
    };
  const later = (member: string, slice: string) => () => {
    throw new Error(`${id}: api.${member} is not available yet (${slice})`);
  };

  const api: HostApi = {
    provide: during("provide", (contractId, implementation) => {
      broker.register(self, contractId, implementation, "provide");
      registrations.providers.push({ contractId, implementation });
    }),
    ingest: during("ingest", (contractId, implementation) => {
      broker.register(self, contractId, implementation, "ingest");
      registrations.ingestors.push({ contractId, implementation });
    }),
    routes: during("routes", (mount) => registrations.routes.push(mount)),
    schedule: during("schedule", (name, cadence, job) => {
      checkJobName(name);
      if (registrations.schedules.some((s) => s.name === name))
        throw new Error(`${id}: job ${name} is scheduled twice`);
      if (typeof job !== "function") throw new TypeError(`${id}: job ${name} has no handler`);
      registrations.schedules.push({ name, cadence: checkCadence(cadence), job });
    }),
    mcpTool: during("mcpTool", (tool) => {
      checkTool(tool as McpTool, registrations.mcpTools);
      registrations.mcpTools.push(tool as McpTool);
    }),
    exportData: during("exportData", (handler) => {
      if (typeof handler !== "function") throw new TypeError(`${id}: exportData needs a handler`);
      if (registrations.exporter) throw new Error(`${id}: exportData is registered twice`);
      registrations.exporter = handler;
    }),
    importData: during("importData", (handler) => {
      if (typeof handler !== "function") throw new TypeError(`${id}: importData needs a handler`);
      if (registrations.importer) throw new Error(`${id}: importData is registered twice`);
      registrations.importer = handler;
    }),
    on: during("on", (event, listener) => {
      if (event !== "contract.changed" && event !== "config.changed")
        throw new Error(`${id}: unknown event ${String(event)}`);
      if (event === "contract.changed") broker.listen(id, listener as (payload: ContractChanged) => unknown);
      registrations.listeners.push({ event, listener: listener as (payload: never) => unknown });
    }),
    plugin: Object.freeze({ ...options.plugin }),
    db: options.db,
    transaction: (fn) => runTransaction(options.db, fn),
    get config() {
      return config;
    },
    contracts: { get: (contractId) => broker.client(self, contractId) },
    emit: (event, payload) => {
      if (event !== "contract.changed") throw new Error(`${id}: only contract.changed can be emitted`);
      broker.emit(self, payload);
    },
    http: createHttpClient({
      fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
      signal: options.signal,
      logger,
    }),
    logger,
    i18n: { t: later("i18n.t", "i18n, M1-20") },
    get instance() {
      return instance;
    },
    clock: instanceClock(() => instance.timeZone, options.now),
    signal: options.signal,
  };
  return {
    api: Object.freeze(api),
    registrations,
    close: () => {
      open = false;
    },
    setConfig: (next) => {
      config = Object.freeze({ ...next });
    },
    setInstance: (next) => {
      instance = Object.freeze({ ...next });
    },
  };
}
