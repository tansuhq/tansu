import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { getConnInfo } from "@hono/node-server/conninfo";
import { argon2idHasher, discoverPlugins, openDatabase, readMigrations } from "@tansuhq/adapter-node";
import { CONTRACTS, type ContractDefinition } from "@tansuhq/contracts";
import {
  backupCadence,
  CORE_MIGRATIONS_OWNER,
  catalogRoutes,
  checkForUpdates,
  createApi,
  createMcp,
  createPluginCatalog,
  createScheduler,
  type DatabaseAdapter,
  jobRoutes,
  type LoadedPlugin,
  type LogLevel,
  leftoverRoutes,
  loadPlugins,
  logSink,
  type PasswordHasher,
  priorityRoutes,
  readBackupSchedule,
  readDisabledPlugins,
  readInstanceSettings,
  readPluginConfigs,
  readProviderOrder,
  readUpdateCheck,
  runMigrations,
  type ScheduledJob,
  updateRoutes,
  type VariableState,
  writeUpdateCheck,
} from "@tansuhq/core";
import type { Instance, PluginManifest } from "@tansuhq/sdk";
import type { Hono } from "hono";
import { createBackupCopier } from "./backup-copy.ts";
import { BACKUP_JOB, backupRoutes, createBackupService } from "./backups.ts";
import { dataExportRoutes, IMPORT_UPLOAD } from "./data-export.ts";
import { buildDiagnostics, createRecentLog, diagnosticsRoutes, type LineSource } from "./diagnostics.ts";
import { createServer } from "./http.ts";
import { createInstaller, installRoutes } from "./install.ts";
import { localeRoutes, readLocales } from "./locales.ts";
import { pluginAssets } from "./plugin-assets.ts";
import { pluginConfigRoutes, readConfigSchemas, revalidateStored } from "./plugin-config.ts";
import { switchRoutes } from "./plugin-switches.ts";
import { type Npm, npmRunner, readPendingChange, readSafeModeRecord } from "./plugin-tree.ts";
import { preferenceRoutes } from "./preferences.ts";
import { createRedactor, redactStoredSecrets } from "./redact.ts";
import { applyPendingRestore, clearStaging, DATABASE_FILE, RESTORE_UPLOAD, restoreRoutes } from "./restore.ts";
import { safeModeRoutes, safeModeStatus } from "./safe-mode.ts";
import { readSpecs } from "./specs.ts";
import { uiRoutes } from "./ui-catalog.ts";

export type Booted = {
  app: Hono;
  /** The `/api` app on its own, for tests that walk its route table. */
  routes: readonly { method: string; path: string }[];
  database: DatabaseAdapter;
  plugins: LoadedPlugin[];
  /** Single contracts with several providers and no admin choice. */
  warnings: readonly string[];
  /** Resolves once the first update check at boot is done, or at once when none runs. */
  updateChecked: Promise<void>;
  close: () => Promise<void>;
};

/** How long `close` waits for running jobs: less than the whole shutdown has (shutdown.ts). */
const CLOSE_WAIT_MS = 3000;

const corePackage = () => createRequire(import.meta.url).resolve("@tansuhq/core/package.json");

/** The core's own migrations, shipped beside its package.json. */
export const coreMigrationsDir = () => join(dirname(corePackage()), "migrations");

/** The version plugins' `engines.tansu` is checked against. */
export const coreVersion = (): string => JSON.parse(readFileSync(corePackage(), "utf8")).version;

/**
 * The instance settings plugins see as `api.instance` until the setup
 * wizard stores the admin's choice in `_tansu_settings`.
 */
export const PROVISIONAL_INSTANCE: Instance = Object.freeze({
  baseCurrency: "EUR",
  currencyExponent: 2,
  numberLocale: "en-US",
  timeZone: "UTC",
  language: "en",
});

/** The settings plugins see. */
const instanceOf = ({ baseCurrency, currencyExponent, numberLocale, timeZone, language }: Instance): Instance =>
  Object.freeze({ baseCurrency, currencyExponent, numberLocale, timeZone, language });

/**
 * Boot steps 2 to 7 of docs/architecture/overview.md (contract resolution
 * joins in M1-14): the app answers /health from the moment `listen` gets
 * it, opens the system of record under `dataDir`, applies the core's
 * migrations, loads the standard plugins from `standardPluginsDir` and the
 * installed ones from `<dataDir>/plugins`, mounts the API with their
 * routes, and only then answers /ready with 200.
 */
export async function boot({
  dataDir,
  webRoot,
  publicUrl,
  trustedHeader,
  trustedProxies,
  setupCode,
  listen = () => {},
  hasher = argon2idHasher(),
  standardPluginsDir,
  instance = PROVISIONAL_INSTANCE,
  log = (line) => console.error(line),
  logLevel = "info",
  setupTimeoutMs,
  contracts,
  npmRegistry = "https://registry.npmjs.org/",
  verified = new Set(),
  registryFetch,
  updateCheck = false,
  updateManifestUrl,
  updateFetch,
  npm = npmRunner(),
  restart = () => {},
  backupCopyDir = null,
  safeMode = false,
  variables = {},
}: {
  dataDir: string;
  webRoot: string;
  /** TANSU_PUBLIC_URL: when https, the session cookie is Secure with the __Host- prefix. */
  publicUrl?: string | null | undefined;
  /** TANSU_TRUSTED_HEADER and TANSU_TRUSTED_PROXIES, or null when the mode is off. */
  trustedHeader?: { header: string; proxies: readonly string[] } | null | undefined;
  /** TANSU_TRUSTED_PROXIES, believed about a visitor's address with or without the header. */
  trustedProxies?: readonly string[] | undefined;
  /** TANSU_SETUP_CODE, asked of who creates the administrator. */
  setupCode?: string | null | undefined;
  listen?: (app: Hono) => void;
  hasher?: PasswordHasher;
  /** The plugins bundled with this build; a failure in one fails the boot. */
  standardPluginsDir?: string | undefined;
  instance?: Instance;
  /** Where log lines end, after the sink has filtered, stamped and redacted them; stderr by default. */
  log?: (line: string) => void;
  /** TANSU_LOG_LEVEL. */
  logLevel?: LogLevel;
  setupTimeoutMs?: number;
  /** The contracts plugins may use; defaults to @tansuhq/contracts' registry. */
  contracts?: ReadonlyMap<string, ContractDefinition>;
  /** TANSU_NPM_REGISTRY, ending in a slash. */
  npmRegistry?: string;
  /** The package names verified.json lists, for the catalog's marks. */
  verified?: ReadonlySet<string>;
  /** How the catalog reaches the registry; the global fetch by default. */
  registryFetch?: typeof fetch;
  /** TANSU_UPDATE_CHECK; off by default here, so a test never reaches the network. */
  updateCheck?: boolean;
  /** The version manifest; the core's UPDATE_MANIFEST_URL by default. */
  updateManifestUrl?: string;
  /** How the update check reaches it; the global fetch by default. */
  updateFetch?: typeof fetch;
  npm?: Npm;
  /** TANSU_BACKUP_COPY_DIR: a second folder that gets a copy of each backup; none when unset. */
  backupCopyDir?: string | null;
  /** TANSU_SAFE_MODE: the core and the standard plugins only; third-party plugins are listed, never run. */
  safeMode?: boolean;
  /** How each TANSU_* variable was given, for the diagnostics bundle. */
  variables?: Record<string, VariableState>;
  /** Ends the process so the supervisor starts it again, after a plugin change. */
  restart?: () => void;
}): Promise<Booted> {
  const { app, markReady, mountApi, mountMcp, mountPluginAssets } = createServer({ webRoot });
  // Every line passes the redactor, so no plugin secret reaches the log (M2-14).
  const redactor = createRedactor();
  // What the diagnostics bundle shows of it depends on who wrote the line.
  const recent = createRecentLog();
  const sinkFor = (source: LineSource) =>
    logSink({
      level: logLevel,
      write: (raw) => {
        const line = redactor.redact(raw);
        recent.add(line, source);
        log(line);
      },
    });
  const sink = sinkFor("core");
  const pluginSinks = { standard: sinkFor("standard plugin"), installed: sinkFor("installed plugin") };
  listen(app);
  mkdirSync(dataDir, { recursive: true });
  clearStaging(dataDir);
  // A restore the admin uploaded replaces the database before anything opens it.
  if (applyPendingRestore(dataDir))
    sink(JSON.stringify({ level: "info", message: "database restored from an upload" }));
  const database = openDatabase(join(dataDir, DATABASE_FILE));
  const backupDir = join(dataDir, "backups");
  let host: Awaited<ReturnType<typeof loadPlugins>> | undefined;
  let api: ReturnType<typeof createApi>;
  let scheduler: ReturnType<typeof createScheduler> | undefined;
  let checkUpdates: () => Promise<void> = async () => {};
  try {
    await runMigrations(database, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrationsDir()) }], {
      backupDir,
    });
    // The admin's choice from setup, once there is one.
    let current = instanceOf((await readInstanceSettings(database.db)) ?? instance);
    // The admin's switches as this boot found them; a change restarts.
    const disabled = await readDisabledPlugins(database.db);
    const discovered = discoverPlugins({ standardDir: standardPluginsDir, installedDir: join(dataDir, "plugins") });
    const storedConfigs = await readPluginConfigs(database.db);
    const discoveredSchemas = readConfigSchemas(
      discovered.flatMap(({ location, packageJson }) => {
        const manifest = packageJson.tansu as PluginManifest | undefined;
        return manifest?.id && manifest.configSchema ? [{ id: manifest.id, dir: location, manifest }] : [];
      }),
      () => {},
    );
    // Before any plugin runs: its setup may already log what it was given.
    redactStoredSecrets(redactor, discoveredSchemas, storedConfigs);
    // After an upgrade, a stored field the new schema refuses reads as its default (M2-26).
    const { configs, review } = revalidateStored(discoveredSchemas, storedConfigs, sink);
    host = await loadPlugins({
      adapter: database,
      discovered,
      coreVersion: coreVersion(),
      runtime: "node",
      instance: current,
      backupDir,
      log: sink,
      pluginLog: (line, source) => pluginSinks[source](line),
      configs,
      choices: { order: await readProviderOrder(database.db) },
      disabled,
      safeMode,
      ...(setupTimeoutMs ? { setupTimeoutMs } : {}),
      ...(contracts ? { contracts } : {}),
    });
    const plugins = host;
    api = createApi({
      db: database.db,
      hasher,
      log: sink,
      uploads: [RESTORE_UPLOAD, IMPORT_UPLOAD],
      // No restart: plugins, the catalog and the shell see the new settings at once.
      onSetup: (settings) => {
        current = instanceOf(settings);
        plugins.setInstance(current);
        void scheduler?.reschedule();
      },
      secure: publicUrl?.startsWith("https:") ?? false,
      publicUrl,
      trustedHeader,
      trustedProxies,
      setupCode,
      // Requests built in tests have no socket behind them.
      clientAddress: (c) => {
        try {
          return getConnInfo(c).remote.address;
        } catch {
          return undefined;
        }
      },
    });
    host.mountRoutes(api);
    const version = coreVersion();
    // The update check runs as the instance's own daily job (ADR 0015).
    checkUpdates = async () => {
      const check = await checkForUpdates({
        fetch: updateFetch ?? globalThis.fetch,
        current: version,
        now: () => new Date(),
        ...(updateManifestUrl ? { url: updateManifestUrl } : {}),
      });
      if (check.status === "failed") sink(JSON.stringify({ level: "warn", message: "update check failed" }));
      await writeUpdateCheck(database.db, check);
    };
    updateRoutes(api, { db: database.db, enabled: updateCheck, current: version });
    const copier = backupCopyDir
      ? createBackupCopier({ db: database.db, dir: backupDir, copyDir: backupCopyDir, log: sink })
      : null;
    const backups = createBackupService({
      database,
      dir: backupDir,
      changePending: () => readPendingChange(join(dataDir, "plugins")) !== null,
      log: sink,
      copier,
    });
    const backupSchedule = await readBackupSchedule(database.db);
    scheduler = createScheduler({
      db: database.db,
      jobs: host.plugins
        .flatMap((plugin): ScheduledJob[] =>
          plugin.state === "ready" && plugin.pluginId
            ? (plugin.registrations?.schedules ?? []).map(({ name, cadence, job }) => ({
                pluginId: plugin.pluginId as string,
                name,
                cadence,
                job,
              }))
            : [],
        )
        .concat(
          updateCheck
            ? [{ pluginId: "tansu", name: "update-check", cadence: { every: "day", at: "04:00" }, job: checkUpdates }]
            : [],
        )
        .concat([
          {
            ...BACKUP_JOB,
            cadence: backupCadence(backupSchedule),
            job: async () => {
              await backups.take("scheduled");
            },
          },
        ]),
      now: () => new Date(),
      timeZone: () => current.timeZone,
      log: sink,
    });
    jobRoutes(api, scheduler);
    backupRoutes(api, { db: database.db, dir: backupDir, service: backups, copier, scheduler });
    const location = new Map(discovered.map((plugin) => [plugin.packageJson.name, plugin.location]));
    const sources = host.plugins.flatMap((plugin) => {
      const dir = location.get(plugin.packageName);
      return plugin.state === "ready" && plugin.pluginId && plugin.manifest?.locales && dir
        ? [{ id: plugin.pluginId, dir, locales: plugin.manifest.locales }]
        : [];
    });
    localeRoutes(api, readLocales(sources, sink));
    const specSources = host.plugins.flatMap((plugin) => {
      const dir = location.get(plugin.packageName);
      return plugin.state === "ready" && plugin.pluginId && plugin.manifest && dir
        ? [{ id: plugin.pluginId, dir, manifest: plugin.manifest }]
        : [];
    });
    mountPluginAssets(
      pluginAssets(
        host.plugins.flatMap((plugin) => {
          const dir = location.get(plugin.packageName);
          return plugin.state === "ready" && plugin.pluginId && plugin.version && dir
            ? [{ id: plugin.pluginId, version: plugin.version, dir }]
            : [];
        }),
      ),
    );
    const configSchemas = readConfigSchemas(specSources, sink);
    uiRoutes(api, host.plugins, readSpecs(specSources, sink), () => current, configSchemas, review);
    pluginConfigRoutes(api, { db: database.db, schemas: configSchemas, host, redactor, review });
    preferenceRoutes(api, { db: database.db });
    priorityRoutes(api, { db: database.db, host });
    const readyVersions = () =>
      new Map(
        plugins.plugins.flatMap((plugin) =>
          plugin.state === "ready" && plugin.version ? [[plugin.packageName, plugin.version] as const] : [],
        ),
      );
    const installer = createInstaller({
      versions: readyVersions,
      standard: () =>
        new Set(plugins.plugins.flatMap((plugin) => (plugin.source === "standard" ? [plugin.packageName] : []))),
      dir: join(dataDir, "plugins"),
      registry: npmRegistry,
      npm,
      backup: () => database.backup(backupDir),
      coreVersion: coreVersion(),
      contracts: new Set((contracts ?? CONTRACTS).keys()),
      installed: () =>
        plugins.plugins.flatMap((plugin) =>
          plugin.state === "ready"
            ? [
                {
                  packageName: plugin.packageName,
                  pluginId: plugin.pluginId,
                  provides: plugin.manifest?.provides ?? [],
                },
              ]
            : [],
        ),
      log: sink,
    });
    installRoutes(api, installer, restart, () =>
      plugins.plugins.map(({ packageName, pluginId, version, source, state, reason }) => ({
        package: packageName,
        pluginId,
        version,
        source,
        state,
        reason,
        disabledByAdmin: pluginId !== null && disabled.has(pluginId),
      })),
    );
    safeModeRoutes(api, safeModeStatus(safeMode, safeMode ? readSafeModeRecord(join(dataDir, "plugins")) : null));
    switchRoutes(api, { db: database.db, plugins: () => plugins.plugins, installer, restart, log: sink });
    const coreMigrations = readMigrations(coreMigrationsDir());
    restoreRoutes(api, {
      database,
      dataDir,
      sets: () => [
        { owner: CORE_MIGRATIONS_OWNER, migrations: coreMigrations },
        ...plugins.plugins.flatMap((plugin) => {
          const dir = location.get(plugin.packageName);
          const migrations = plugin.manifest?.migrations;
          const found = discovered.find((candidate) => candidate.location === dir);
          return plugin.state === "ready" && plugin.pluginId && migrations && found
            ? [{ owner: plugin.pluginId, migrations: found.readMigrations(migrations) }]
            : [];
        }),
      ],
      backup: () => database.backup(backupDir),
      installer,
      restart,
      log: sink,
    });
    dataExportRoutes(api, { plugins: () => plugins.plugins, backup: () => database.backup(backupDir), log: sink });
    leftoverRoutes(api, {
      db: database.db,
      loaded: () => new Set(plugins.plugins.flatMap((plugin) => (plugin.pluginId ? [plugin.pluginId] : []))),
      backup: () => database.backup(backupDir),
    });
    catalogRoutes(
      api,
      createPluginCatalog({
        registry: npmRegistry,
        verified,
        log: sink,
        ...(registryFetch ? { fetch: registryFetch } : {}),
      }),
      readyVersions,
    );
    diagnosticsRoutes(api, () =>
      buildDiagnostics({
        from: "server",
        dataDir,
        coreVersion: version,
        coreMigrations: coreMigrationsDir(),
        standardPluginsDir,
        configuration: { variables, problems: [] },
        db: database.db,
        log: recent.entries,
      }),
    );
  } catch (error) {
    host?.stop();
    await database.close();
    throw error;
  }
  const loaded = host;
  const jobs = scheduler;
  mountApi(api);
  mountMcp(createMcp({ db: database.db, plugins: () => loaded.plugins, version: coreVersion(), publicUrl, log: sink }));
  markReady();
  // Jobs start once the server answers: a catch-up run must not hold up /ready.
  void jobs
    .start()
    .catch((error) =>
      sink(JSON.stringify({ level: "error", message: "scheduler failed to start", error: String(error) })),
    );
  // A new instance learns about releases now, not at the first 04:00.
  const updateChecked = updateCheck
    ? readUpdateCheck(database.db)
        .then((stored) => (stored ? undefined : checkUpdates()))
        .catch((error) =>
          sink(JSON.stringify({ level: "error", message: "update check failed", error: String(error) })),
        )
    : Promise.resolve();
  return {
    app,
    routes: api.routes.map(({ method, path }) => ({ method, path })),
    database,
    plugins: loaded.plugins,
    warnings: loaded.warnings,
    updateChecked,
    close: async () => {
      jobs.stop();
      loaded.stop();
      // Neither a job that ignores its signal nor a slow update check may
      // hold the shutdown up: the supervisor kills the server after 5 s.
      let wait: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all([updateChecked, jobs.idle()]),
        new Promise((resolve) => (wait = setTimeout(resolve, CLOSE_WAIT_MS))),
      ]);
      clearTimeout(wait);
      await database.close();
    },
  };
}
