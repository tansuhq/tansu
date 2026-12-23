import { CONTRACTS, type ContractDefinition } from "@tansuhq/contracts";
import { type Instance, type PluginManifest, PluginManifestSchema, type RouteEnv, type Runtime } from "@tansuhq/sdk";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import semver from "semver";
import type { ApiEnv } from "../auth/http.ts";
import { hasRole } from "../auth/users.ts";
import type { DatabaseAdapter } from "../database.ts";
import { describeError } from "../http-errors.ts";
import { MigrationError, runMigrations } from "../migrations.ts";
import { ContractBroker, type ContractChoices } from "./contracts.ts";
import type { DiscoveredPlugin } from "./discovered.ts";
import { createHostApi, type Registrations } from "./host-api.ts";
import { plugins as pluginsTable } from "./schema.ts";
import { ADMIN_DISABLED_REASON, SAFE_MODE_REASON } from "./switches.ts";

// Boot steps 3 to 5 of docs/architecture/overview.md for every discovered
// plugin: validate, migrate, set up. A third-party failure disables that
// plugin with a reason; a standard plugin failure fails the boot.

export const SETUP_TIMEOUT_MS = 10_000;

export class PluginLoadError extends Error {
  constructor(
    readonly packageName: string,
    reason: string,
    options?: { cause?: unknown },
  ) {
    super(`plugins: standard plugin ${packageName} failed: ${reason}`, options);
    this.name = "PluginLoadError";
  }
}

export type LoadedPlugin = {
  packageName: string;
  pluginId: string | null;
  version: string | null;
  source: "standard" | "installed";
  state: "ready" | "disabled";
  reason: string | null;
  manifest: PluginManifest | null;
  registrations: Registrations | null;
};

export type PluginHost = {
  plugins: LoadedPlugin[];
  /** Mounts each ready plugin's routes at `/p/<id>/` on the `/api` app, behind the default role rules. */
  mountRoutes(api: Hono<ApiEnv>): void;
  /** Aborts `api.signal` for every plugin. */
  stop(): void;
  /** For the admin: single contracts with several providers and no choice. */
  warnings: readonly string[];
  /**
   * Hands a ready plugin its new settings: `api.config` changes, then its
   * config.changed listeners run in turn; one that throws is logged, never
   * thrown back. No restart.
   */
  setConfig(pluginId: string, config: Readonly<Record<string, unknown>>): Promise<void>;
  /** The contracts with a priority that several plugins provide, in the order they are asked. */
  priorities(): { contract: string; providers: string[] }[];
  /** Changes that order for one contract, with no restart. */
  reorder(contractId: string, order: readonly string[]): void;
  /** Hands every loaded plugin the instance settings that setup stored: `api.instance` and `api.clock` follow. */
  setInstance(instance: Instance): void;
};

export type LoadOptions = {
  adapter: DatabaseAdapter;
  discovered: readonly DiscoveredPlugin[];
  coreVersion: string;
  runtime: Runtime;
  instance: Instance;
  backupDir: string;
  now?: () => Date;
  /** The transport behind each plugin's `api.http.fetch`; the platform's fetch when absent. */
  fetch?: typeof fetch;
  log?: (line: string) => void;
  /** Where `api.logger` of a plugin from `source` writes; `log` when absent. */
  pluginLog?: (line: string, source: DiscoveredPlugin["source"]) => void;
  setupTimeoutMs?: number;
  /** The contracts this core knows; defaults to @tansuhq/contracts' registry. */
  contracts?: ReadonlyMap<string, ContractDefinition>;
  /** The admin's provider choices. */
  choices?: ContractChoices;
  /** Each plugin's stored settings, by plugin id; `{}` for one without. */
  configs?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** The plugin ids an admin disabled: skipped before any of their code runs, standard ones included. */
  disabled?: ReadonlySet<string>;
  /** Safe mode: every third-party plugin is recorded as disabled before any of its code runs. */
  safeMode?: boolean;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Candidate = LoadedPlugin & { discovered: DiscoveredPlugin };

export async function loadPlugins(options: LoadOptions): Promise<PluginHost> {
  const { adapter, coreVersion, runtime } = options;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => console.error(line));
  const controller = new AbortController();
  const broker = new ContractBroker(options.contracts ?? CONTRACTS, log);

  const candidates: Candidate[] = options.discovered.map((discovered, index) => {
    const pkg = discovered.packageJson;
    return {
      discovered,
      // An unnamed package still needs a key of its own in _tansu_plugins.
      packageName: typeof pkg.name === "string" ? pkg.name : `(unnamed #${index}) ${discovered.location}`,
      pluginId: null,
      version: typeof pkg.version === "string" ? pkg.version : null,
      source: discovered.source,
      state: "ready",
      reason: null,
      manifest: null,
      registrations: null,
    };
  });

  const disable = (candidate: Candidate, reason: string, cause?: unknown) => {
    if (candidate.source === "standard") throw new PluginLoadError(candidate.packageName, reason, { cause });
    candidate.state = "disabled";
    candidate.reason = reason;
    if (candidate.pluginId) broker.forget(candidate.pluginId);
    log(JSON.stringify({ level: "warn", message: "plugin disabled", package: candidate.packageName, reason }));
  };
  // An admin's switch, and what it takes with it, never fails the boot:
  // the admin could not turn it back on from a server that does not start.
  const switchedOff = new Map<Candidate, string>();
  const switchOff = (candidate: Candidate, reason: string, cause = reason) => {
    candidate.state = "disabled";
    candidate.reason = reason;
    switchedOff.set(candidate, cause);
    log(JSON.stringify({ level: "info", message: "plugin disabled", package: candidate.packageName, reason }));
  };
  const live = () => candidates.filter((c) => c.state === "ready");

  // Step 3: validate, without running plugin code.
  for (const candidate of candidates) {
    const pkg = candidate.discovered.packageJson;
    if (candidate.discovered.packageError !== null) {
      disable(candidate, `package.json: ${candidate.discovered.packageError}`);
      continue;
    }
    const parsed = PluginManifestSchema.safeParse(pkg.tansu);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      disable(
        candidate,
        `invalid manifest: ${first ? `${["tansu", ...first.path].join(".")}: ${first.message}` : "no manifest"}`,
      );
      continue;
    }
    candidate.manifest = parsed.data;
    candidate.pluginId = parsed.data.id;
    if (options.disabled?.has(parsed.data.id)) {
      switchOff(candidate, ADMIN_DISABLED_REASON);
      continue;
    }
    if (options.safeMode && candidate.source !== "standard") {
      switchOff(candidate, SAFE_MODE_REASON);
      continue;
    }
    const range = (pkg.engines as Record<string, unknown> | undefined)?.tansu;
    if (typeof range !== "string" || semver.validRange(range) === null) {
      disable(candidate, "engines.tansu is missing or not a semver range");
      continue;
    }
    if (!semver.satisfies(coreVersion, range, { includePrerelease: true })) {
      disable(candidate, `engines.tansu ${range} excludes this core (${coreVersion})`);
      continue;
    }
    if (parsed.data.kind !== "theme" && !parsed.data.runtimes?.includes(runtime)) {
      disable(candidate, `runtimes does not include ${runtime}`);
      continue;
    }
    // An unknown optional contract is simply missing; an unknown provided or
    // required one means this core is too old for the plugin.
    const unknown = [...(parsed.data.provides ?? []), ...(parsed.data.requires ?? [])].find(
      (id) => !broker.definition(id),
    );
    if (unknown) disable(candidate, `${unknown} is not a contract this core knows`);
  }
  // Standard plugins win an id; installed duplicates of each other all lose.
  const byId = new Map<string, Candidate[]>();
  for (const candidate of live()) {
    const id = candidate.pluginId as string;
    byId.set(id, [...(byId.get(id) ?? []), candidate]);
  }
  for (const [id, group] of byId) {
    if (group.length < 2) continue;
    const standard = group.filter((c) => c.source === "standard");
    if (standard.length > 1) throw new PluginLoadError(standard[1]?.packageName ?? id, `duplicate plugin id ${id}`);
    for (const candidate of group) if (candidate.source !== "standard") disable(candidate, `duplicate plugin id ${id}`);
  }

  // Step 4: migrations, after one backup. A failing third-party set is
  // dropped and the rest retried; what applied before it stays applied.
  const sets = new Map<
    string,
    { owner: string; candidate: Candidate; migrations: ReturnType<DiscoveredPlugin["readMigrations"]> }
  >();
  for (const candidate of live()) {
    const dir = candidate.manifest?.migrations;
    if (!dir) continue;
    try {
      const owner = candidate.pluginId as string;
      sets.set(owner, { owner, candidate, migrations: candidate.discovered.readMigrations(dir) });
    } catch (error) {
      disable(candidate, `migrations: ${message(error)}`, error);
    }
  }
  for (;;) {
    const pending = [...sets.values()].filter((set) => set.candidate.state === "ready");
    try {
      await runMigrations(adapter, pending, { backupDir: options.backupDir });
      break;
    } catch (error) {
      const set = error instanceof MigrationError ? sets.get(error.owner) : undefined;
      if (!set) throw error;
      disable(set.candidate, message(error), error);
      sets.delete(set.owner);
    }
  }

  // Step 5: import and set up, one plugin at a time.
  const timeout = options.setupTimeoutMs ?? SETUP_TIMEOUT_MS;
  const routeApps = new Map<Candidate, Hono<RouteEnv>>();
  const handles = new Map<Candidate, ReturnType<typeof createHostApi>>();
  for (const candidate of live()) {
    const manifest = candidate.manifest as PluginManifest;
    if (manifest.kind === "theme") continue;
    const handle = createHostApi({
      plugin: { id: manifest.id, version: candidate.version ?? "0.0.0" },
      source: candidate.source,
      manifest,
      broker,
      db: adapter.db,
      config: options.configs?.get(manifest.id) ?? {},
      instance: options.instance,
      now,
      log: options.pluginLog ? (line) => options.pluginLog?.(line, candidate.source) : log,
      signal: controller.signal,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    try {
      const entry = await candidate.discovered.importEntry();
      const definition = entry.default as { setup?: unknown } | undefined;
      if (typeof definition?.setup !== "function")
        throw new Error("the entry's default export is not definePlugin({ setup })");
      const setup = definition.setup as (api: unknown) => unknown;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.resolve().then(() => setup.call(definition, handle.api)),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`setup did not finish within ${timeout / 1000} s`)), timeout);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      handle.close();
      // Built now, so a mount callback that throws disables its plugin
      // like any other setup failure.
      if (handle.registrations.routes.length) {
        const sub = new Hono<RouteEnv>();
        sub.use(defaultRoles);
        for (const mount of handle.registrations.routes) mount(sub);
        routeApps.set(candidate, sub);
      }
      candidate.registrations = handle.registrations;
      handles.set(candidate, handle);
    } catch (error) {
      disable(candidate, `setup: ${message(error)}`, error);
    } finally {
      handle.close();
    }
  }

  // Step 6: resolve contracts. A plugin that did not register what it
  // provides is broken; a consumer whose requires has no ready provider is
  // disabled, which can take other providers with it, so repeat until stable.
  for (const candidate of live()) {
    const missing = (candidate.manifest?.provides ?? []).find(
      (id) => !broker.providers(id).some((p) => p.pluginId === candidate.pluginId),
    );
    if (missing) disable(candidate, `provides ${missing} but did not register it during setup`);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const candidate of live()) {
      const missing = (candidate.manifest?.requires ?? []).find((id) => broker.providers(id).length === 0);
      if (missing) {
        const provider = [...switchedOff].find(([c]) => c.manifest?.provides?.includes(missing));
        if (!provider) disable(candidate, `requires ${missing}, which no ready plugin provides`);
        else {
          const why = provider[1] === SAFE_MODE_REASON ? "safe mode skipped" : "an admin disabled";
          switchOff(candidate, `requires ${missing}, whose provider ${why}`, provider[1]);
        }
        changed = true;
      }
    }
  }
  broker.resolve(options.choices);

  await record(adapter, candidates, now());
  const loaded: LoadedPlugin[] = candidates.map(({ discovered: _, ...rest }) => rest);
  return {
    plugins: loaded,
    mountRoutes: (api) => {
      for (const [candidate, sub] of routeApps)
        if (candidate.state === "ready") api.route(`/p/${candidate.pluginId}`, sub as unknown as Hono<ApiEnv>);
    },
    stop: () => controller.abort(),
    warnings: broker.warnings,
    priorities: () => broker.priorities(),
    reorder: (contractId, order) => broker.reorder(contractId, order),
    setInstance: (instance) => {
      for (const handle of handles.values()) handle.setInstance(instance);
    },
    setConfig: async (pluginId, config) => {
      const candidate = candidates.find((c) => c.pluginId === pluginId && c.state === "ready");
      const handle = candidate && handles.get(candidate);
      if (!handle) throw new Error(`plugins: ${pluginId} is not a ready plugin`);
      handle.setConfig(config);
      for (const { event, listener } of handle.registrations.listeners) {
        if (event !== "config.changed") continue;
        try {
          await listener({ config: handle.api.config } as never);
        } catch (error) {
          log(
            JSON.stringify({
              level: "error",
              message: "config.changed listener failed",
              plugin: pluginId,
              error: describeError(error),
            }),
          );
        }
      }
    },
  };
}

/** GET and HEAD need viewer; every other method needs editor (docs/plugin-api.md, Routes). */
const defaultRoles: MiddlewareHandler<RouteEnv> = async (c: Context<RouteEnv>, next) => {
  const user = c.get("user") as RouteEnv["Variables"]["user"] | undefined;
  if (!user) return c.json({ error: { code: "unauthenticated", message: "log in first" } }, 401);
  const needed = ["GET", "HEAD"].includes(c.req.method) ? "viewer" : "editor";
  if (!hasRole(user.role, needed))
    return c.json({ error: { code: "forbidden", message: `this needs the ${needed} role` } }, 403);
  return next();
};

async function record(adapter: DatabaseAdapter, candidates: Candidate[], at: Date) {
  const updatedAt = at.toISOString();
  for (const c of candidates) {
    const row = {
      pluginId: c.pluginId,
      version: c.version,
      source: c.source,
      state: c.state,
      reason: c.reason,
      updatedAt,
    };
    await adapter.db
      .insert(pluginsTable)
      .values({ packageName: c.packageName, ...row })
      .onConflictDoUpdate({ target: pluginsTable.packageName, set: row });
  }
}
