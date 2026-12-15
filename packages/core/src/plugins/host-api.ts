import type {
  Cadence,
  ContractChanged,
  HostApi,
  Instance,
  Job,
  Logger,
  McpTool,
  PluginManifest,
  RouteEnv,
} from "@tansuhq/sdk";
import type { Hono } from "hono";
import type { Database } from "../database.ts";
import type { ContractBroker } from "./contracts.ts";

// The `api` a plugin's setup receives, scoped to that plugin. Contracts and
// contract.changed go through the broker (M1-14); http and i18n arrive with
// their slices and say so when called.

export class RegistrationClosedError extends Error {
  constructor(pluginId: string, method: string) {
    super(`${pluginId}: api.${method} is only available during setup`);
    this.name = "RegistrationClosedError";
  }
}

/** Field names that may carry financial data or personal text (rule 29); the structured logger of M1-18 replaces this. */
const SENSITIVE = /amount|balance|description|merchant|account|note|memo|payee|iban|value|price|total/i;

export function pluginLogger(pluginId: string, sink: (line: string) => void): Logger {
  const write =
    (level: "debug" | "info" | "warn" | "error") =>
    (message: string, fields: Record<string, unknown> = {}) => {
      const safe = Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, SENSITIVE.test(key) ? "[redacted]" : value]),
      );
      sink(JSON.stringify({ level, plugin: pluginId, message, ...safe }));
    };
  return { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
}

/** `now`, `today` and `month` in the instance's time zone. */
export function instanceClock(timeZone: string, now: () => Date = () => new Date()) {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const today = () => {
    const parts = Object.fromEntries(format.formatToParts(now()).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  return { now, today, month: () => today().slice(0, 7) };
}

export type Registrations = {
  routes: ((app: Hono<RouteEnv>) => void)[];
  schedules: { cadence: Cadence; job: Job }[];
  mcpTools: McpTool[];
  listeners: { event: string; listener: (payload: never) => unknown }[];
  providers: { contractId: string; implementation: unknown }[];
  ingestors: { contractId: string; handler: unknown }[];
};

export type HostApiHandle = { api: HostApi; registrations: Registrations; close: () => void };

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
}): HostApiHandle {
  const id = options.plugin.id;
  const { broker, manifest, source } = options;
  const self = { id, source, manifest };
  let open = true;
  const registrations: Registrations = {
    routes: [],
    schedules: [],
    mcpTools: [],
    listeners: [],
    providers: [],
    ingestors: [],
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
    ingest: during("ingest", (contractId, handler) => {
      broker.register(self, contractId, handler, "ingest");
      registrations.ingestors.push({ contractId, handler });
    }),
    routes: during("routes", (mount) => registrations.routes.push(mount)),
    schedule: during("schedule", (cadence, job) => registrations.schedules.push({ cadence, job })),
    mcpTool: during("mcpTool", (tool) => registrations.mcpTools.push(tool as McpTool)),
    on: during("on", (event, listener) => {
      if (event !== "contract.changed" && event !== "config.changed")
        throw new Error(`${id}: unknown event ${String(event)}`);
      if (event === "contract.changed") broker.listen(id, listener as (payload: ContractChanged) => unknown);
      registrations.listeners.push({ event, listener: listener as (payload: never) => unknown });
    }),
    plugin: Object.freeze({ ...options.plugin }),
    db: options.db,
    config: Object.freeze({ ...options.config }),
    contracts: { get: (contractId) => broker.client(self, contractId) },
    emit: (event, payload) => {
      if (event !== "contract.changed") throw new Error(`${id}: only contract.changed can be emitted`);
      broker.emit(self, payload);
    },
    http: { fetch: later("http.fetch", "a later slice") as typeof fetch },
    logger: pluginLogger(id, options.log),
    i18n: { t: later("i18n.t", "i18n, M1-20") },
    instance: Object.freeze({ ...options.instance }),
    clock: instanceClock(options.instance.timeZone, options.now),
    signal: options.signal,
  };
  return {
    api: Object.freeze(api),
    registrations,
    close: () => {
      open = false;
    },
  };
}
