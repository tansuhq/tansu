import type { IngestResult, ReleaseResult } from "@tansuhq/contracts";
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import type { Context, Hono } from "hono";
import type { z } from "zod";
import type { HttpFetch } from "./http.ts";

// The host API a plugin's setup receives (docs/plugin-api.md, Host API).
// Types only: the core implements them (M1-13 onwards). Every member is
// portable, so one plugin runs on Node and on Workers.

export type Role = "admin" | "editor" | "viewer";

/** What a plugin route reads from `c.get("user")`. */
export type RouteUser = { id: number; role: Role };
export type RouteEnv = { Variables: { user: RouteUser } };
/** What a route handler receives, for handlers and helpers written outside `routes()`. */
export type RouteContext = Context<RouteEnv>;

import type { Cadence } from "./cadence.ts";
import type { ExportHandler, ImportHandler } from "./data-export.ts";

export type { Cadence };
/** A scheduled job's handler: `now` is the run's start, `signal` aborts when the server stops. */
export type Job = (run: { signal: AbortSignal; now: Date }) => void | Promise<void>;

export type ContractChanged = { contractId: string; months?: string[] };
export type ConfigChanged = { config: Readonly<Record<string, unknown>> };
export type HostEvents = { "contract.changed": ContractChanged; "config.changed": ConfigChanged };

/** What `api.ingest`'s handler answers (docs/contracts/v1.md, Ingestion contracts). */
export type { IngestResult };

export type McpTool<Input extends z.ZodType = z.ZodType> = {
  /** snake_case; prefixed with the plugin id by the core: `query` from `expenses` is `expenses_query`. */
  name: string;
  /** Read by a model, in English: what the tool answers, in which unit. The core adds that the output is data. */
  description: string;
  /** A `z.strictObject`, so that a misspelt field is refused and not ignored. */
  input: Input;
  /** Answers a JSON object and changes nothing; throws `ToolRefusedError` to tell the model what to change. */
  run: (input: z.infer<Input>, context: { signal: AbortSignal }) => unknown | Promise<unknown>;
};

export type Logger = Record<
  "debug" | "info" | "warn" | "error",
  (message: string, fields?: Record<string, unknown>) => void
>;

export type Instance = {
  baseCurrency: string;
  currencyExponent: number;
  numberLocale: string;
  timeZone: string;
  /** The instance's default language, such as `en` or `it`: for text a plugin stores, not for what the UI shows. */
  language: string;
};

export type Clock = {
  now(): Date;
  /** `YYYY-MM-DD` in the instance's time zone. */
  today(): string;
  /** `YYYY-MM` in the instance's time zone. */
  month(): string;
};

export interface ContractClients {
  /**
   * A client for a contract the manifest lists in `requires` or `optional`;
   * null for a missing optional one. Typed clients arrive with the contracts
   * package; until then the result is untyped.
   */
  get(contractId: string): unknown;
}

/** What a plugin gives to accept an ingestion contract; the core checks what goes in and out. */
export type Ingestion = {
  ingest(batch: never): IngestResult | Promise<IngestResult>;
  /** Makes a source's rows the user's own. */
  release(query: { source: string }): ReleaseResult | Promise<ReleaseResult>;
};

export interface HostApi {
  // Registration, during setup only.
  provide(contractId: string, implementation: Record<string, (...args: never[]) => unknown>): void;
  ingest(contractId: string, implementation: Ingestion): void;
  routes(mount: (app: Hono<RouteEnv>) => void): void;
  /** Runs `job` on `cadence` in the instance's time zone; `name` (kebab-case, unique in the plugin) keys its stored state. */
  schedule(name: string, cadence: Cadence, job: Job): void;
  mcpTool<Input extends z.ZodType>(tool: McpTool<Input>): void;
  /** Hands the instance's data export this plugin's tables, each as CSV or JSON; once per plugin. */
  exportData(handler: ExportHandler): void;
  /** Takes back this plugin's JSON export, as the admin uploads it; once per plugin. */
  importData(handler: ImportHandler): void;
  on<E extends keyof HostEvents>(event: E, listener: (payload: HostEvents[E]) => void | Promise<void>): void;

  // Services.
  readonly plugin: { id: string; version: string };
  readonly db: SQLiteAsyncDatabase<"sync" | "async", unknown>;
  /**
   * Runs `fn` with the plugin's database and commits when it resolves; a
   * throw undoes every write in it. Await only the database in `fn`, and do
   * not start another transaction in it: that one throws.
   */
  transaction<T>(fn: (tx: HostApi["db"]) => Promise<T>): Promise<T>;
  readonly config: Readonly<Record<string, unknown>>;
  readonly contracts: ContractClients;
  emit(event: "contract.changed", payload: ContractChanged): void;
  /** `fetch` with a timeout, a body limit and no cookies; see `createHttpClient`. */
  readonly http: { fetch: HttpFetch };
  readonly logger: Logger;
  readonly i18n: { t(key: string, params?: Record<string, string | number>): string };
  readonly instance: Instance;
  readonly clock: Clock;
  readonly signal: AbortSignal;
}

export type PluginDefinition = {
  /** Registers everything the plugin does; may be async, must finish within 10 seconds. */
  setup(api: HostApi): void | Promise<void>;
};

const DEFINITION = Symbol.for("tansu.plugin-definition");

/** The default export of a plugin's entry module. */
export function definePlugin(definition: PluginDefinition): PluginDefinition {
  if (typeof definition?.setup !== "function") throw new TypeError("definePlugin: setup must be a function");
  return Object.freeze({ ...definition, [DEFINITION]: true });
}

/** True for a value `definePlugin` returned, as the core checks a plugin's default export. */
export function isPluginDefinition(value: unknown): value is PluginDefinition {
  return typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[DEFINITION] === true;
}
