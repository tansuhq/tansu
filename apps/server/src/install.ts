import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkPageCss, checkTheme } from "@tansuhq/cli";
import {
  type ApiEnv,
  type CandidateDetails,
  candidateDetails,
  checkInstallCandidate,
  type InstalledPlugin,
  isRegistryName,
  isVersionSpec,
  packumentUrl,
  requireRole,
  resolveVersion,
} from "@tansuhq/core";
import type { Hono } from "hono";
import {
  findNativeCode,
  type Npm,
  npmFlags,
  readPendingChange,
  restoreTree,
  snapshotTree,
  writePendingChange,
} from "./plugin-tree.ts";

// The install pipeline of ADR 0022, steps 1 to 6, and its admin endpoint.
// The registry is the only source: a request names a package and a version,
// never a URL, path or git spec. Nothing installed is imported here: the
// new code loads at the restart that follows.

type Refusal = Extract<InstallOutcome, { ok: false }>;

export type InstallOutcome =
  | { ok: true; package: string; version: string; pluginId: string }
  | {
      ok: false;
      status: 404 | 409 | 422 | 500 | 502;
      code: string;
      message: string;
      fields?: Record<string, string>;
    };

export type InstallerOptions = {
  /** `<data>/plugins`: the npm prefix of the installed plugins. */
  dir: string;
  /** TANSU_NPM_REGISTRY, ending in a slash. */
  registry: string;
  npm: Npm;
  /** Step 5: a database backup, before the restart loads new code. */
  backup: () => Promise<string>;
  coreVersion: string;
  /** The contract ids this core knows. */
  contracts: ReadonlySet<string>;
  /** The ready plugins, for `requires` and duplicate ids. */
  installed: () => readonly InstalledPlugin[];
  /** The version each loaded package runs, for the dry run; none by default. */
  versions?: () => ReadonlyMap<string, string>;
  /** The standard plugins' package names: they ship with Tansu and cannot be uninstalled. */
  standard?: () => ReadonlySet<string>;
  fetch?: typeof fetch;
  now?: () => Date;
  log?: (line: string) => void;
  registryTimeoutMs?: number;
};

/** The dry run: what installing would mean, before anything is installed. */
export type CheckOutcome =
  | {
      ok: true;
      package: string;
      /** The exact version the request resolves to. */
      version: string;
      /** The version this instance runs, or null. */
      installed: string | null;
      /** Whether the install pipeline would accept it; `reason` says why not. */
      installable: boolean;
      reason: string | null;
      /** Null when the manifest is invalid. */
      plugin: CandidateDetails | null;
    }
  | Refusal;

/** A loaded plugin as GET /_tansu/plugins lists it. */
export type LoadedPluginRow = {
  package: string;
  pluginId: string | null;
  version: string | null;
  source: "standard" | "installed";
  state: "ready" | "disabled";
  /** Why it is disabled, or null. */
  reason: string | null;
  /** Whether an admin's switch keeps it off. */
  disabledByAdmin: boolean;
};

export type UninstallOutcome = { ok: true; package: string; version: string } | Refusal;

export type Installer = {
  install(name: unknown, version: unknown): Promise<InstallOutcome>;
  /** Removes an installed package through the same snapshot, marker and restart; its data stays. */
  uninstall(name: unknown): Promise<UninstallOutcome>;
  check(name: unknown, version: unknown): Promise<CheckOutcome>;
  /**
   * Takes the one-change slot for a change that ends in a restart without
   * npm, such as an admin's switch: null while another change runs or waits
   * for a restart, otherwise a function that gives the slot back if the
   * change fails.
   */
  claim(): (() => void) | null;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createInstaller(options: InstallerOptions): Installer {
  const { dir, registry, npm, coreVersion, contracts } = options;
  const fetchJson = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => console.error(line));
  const timeoutMs = options.registryTimeoutMs ?? 30_000;
  // One change at a time; after a success, none until the restart.
  let state: "idle" | "busy" | "done" = "idle";

  const fail = (status: Refusal["status"], code: string, text: string): Refusal => ({
    ok: false,
    status,
    code,
    message: text,
  });
  const warn = (text: string, fields: Record<string, unknown>) =>
    log(JSON.stringify({ level: "warn", message: text, ...fields }));

  // Step 1: the packument, read as plain JSON; a redirect is refused.
  async function packument(name: string): Promise<{ doc: Record<string, unknown> } | { failed: Refusal }> {
    let response: Response;
    try {
      response = await fetchJson(packumentUrl(registry, name), {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      warn("plugin registry unreachable", { package: name, reason: message(error) });
      return { failed: fail(502, "registry_unreachable", "the plugin registry cannot be reached") };
    }
    if (response.status === 404) return { failed: fail(404, "not_found", `${name} is not on the registry`) };
    const body: unknown = response.ok ? await response.json().catch(() => null) : null;
    if (typeof body !== "object" || body === null || (body as { name?: unknown }).name !== name) {
      warn("plugin registry answered unexpectedly", { package: name, status: response.status });
      return { failed: fail(502, "registry_error", "the plugin registry gave an unusable answer") };
    }
    return { doc: body as Record<string, unknown> };
  }

  const candidate = (doc: Record<string, unknown>) =>
    checkInstallCandidate(doc, { coreVersion, runtime: "node", contracts, installed: options.installed() });

  // Steps 2 to 6, once the version is checked. A failure after npm ran
  // restores the snapshot.
  async function apply(name: string, version: string, pluginId: string): Promise<InstallOutcome> {
    mkdirSync(dir, { recursive: true });
    snapshotTree(dir);
    const rollback = async (outcome: InstallOutcome): Promise<InstallOutcome> => {
      try {
        await restoreTree(dir, npm);
      } catch (error) {
        warn("plugin rollback failed", { package: name, version, reason: message(error) });
        return fail(500, "rollback_failed", "the install failed and the previous plugins could not be restored");
      }
      return outcome;
    };
    try {
      await npm(["install", ...npmFlags(dir), "--registry", registry, "--save-exact", `${name}@${version}`]);
    } catch (error) {
      warn("plugin install failed", { package: name, version, reason: message(error) });
      return rollback(fail(502, "install_failed", `npm could not install ${name}@${version}`));
    }
    // The tarball's own package.json must say what the registry metadata said.
    let installed: Record<string, unknown> | null = null;
    try {
      installed = JSON.parse(readFileSync(join(dir, "node_modules", name, "package.json"), "utf8"));
    } catch {}
    const recheck = installed && installed.version === version ? candidate(installed) : null;
    if (!recheck?.ok || recheck.pluginId !== pluginId)
      return rollback(
        fail(
          422,
          "plugin_rejected",
          `the installed package does not match the registry metadata of ${name}@${version}`,
        ),
      );
    const native = findNativeCode(dir);
    if (native) return rollback(fail(422, "native_code", `${name}@${version} brings native code: ${native}`));
    // A theme is data the shell will serve as CSS: the same check its author
    // runs (docs/theming.md), here on the tarball's own files.
    if ((installed?.tansu as { kind?: unknown } | undefined)?.kind === "theme") {
      const problems = checkTheme(join(dir, "node_modules", name));
      if (problems.length > 0) {
        const listed = problems.slice(0, 5).map((problem) => `${problem.field}: ${problem.message}`);
        if (problems.length > 5) listed.push(`and ${problems.length - 5} more`);
        return rollback(
          fail(422, "theme_rejected", `${name}@${version} fails tansu theme check: ${listed.join("; ")}`),
        );
      }
    }
    // A custom page's stylesheet is linked into the shell's document: the
    // check that keeps it inside the plugin's scope (ADR 0028), on the
    // tarball's own file.
    const pageCss = pageCssProblems(join(dir, "node_modules", name), installed, pluginId);
    if (pageCss.length > 0) {
      const listed = pageCss.slice(0, 5);
      if (pageCss.length > 5) listed.push(`and ${pageCss.length - 5} more`);
      return rollback(
        fail(422, "page_css_rejected", `${name}@${version} has a ui.css the shell refuses: ${listed.join("; ")}`),
      );
    }
    try {
      await options.backup();
    } catch (error) {
      warn("backup before plugin change failed", { package: name, version, reason: message(error) });
      return rollback(fail(500, "backup_failed", "the database backup failed, so the change was undone"));
    }
    writePendingChange(dir, { package: name, version, at: now().toISOString(), rolledBack: false });
    log(JSON.stringify({ level: "info", message: "plugin installed; restarting", package: name, version }));
    return { ok: true, package: name, version, pluginId };
  }

  const invalid = (name: unknown, version: unknown): Refusal | null => {
    const fields: Record<string, string> = {};
    if (typeof name !== "string" || !isRegistryName(name)) fields.name = "invalid";
    if (typeof version !== "string" || !isVersionSpec(version)) fields.version = "invalid";
    return Object.keys(fields).length
      ? { ...fail(422, "validation", "name a registry package and a version, range or tag"), fields }
      : null;
  };

  return {
    async check(name, version = "latest") {
      const refused = invalid(name, version);
      if (refused) return refused;
      const fetched = await packument(name as string);
      if ("failed" in fetched) return fetched.failed;
      const exact = resolveVersion(fetched.doc, version as string);
      if (!exact) return fail(404, "version_not_found", `${name} has no version matching ${version}`);
      const raw = (fetched.doc.versions as Record<string, unknown>)[exact];
      const manifest =
        typeof raw === "object" && raw !== null && (raw as { name?: unknown }).name === name
          ? (raw as Record<string, unknown>)
          : null;
      const checked = manifest
        ? candidate(manifest)
        : ({ ok: false, reason: "the registry metadata is not a package" } as const);
      return {
        ok: true,
        package: name as string,
        version: exact,
        installed: options.versions?.().get(name as string) ?? null,
        installable: checked.ok,
        reason: checked.ok ? null : checked.reason,
        plugin: manifest ? candidateDetails(manifest, { coreVersion, installed: options.installed() }) : null,
      };
    },

    claim() {
      if (state !== "idle" || readPendingChange(dir)) return null;
      state = "done";
      return () => {
        state = "idle";
      };
    },

    async uninstall(name) {
      if (typeof name !== "string" || !isRegistryName(name))
        return { ...fail(422, "validation", "name an installed package"), fields: { name: "invalid" } };
      if (options.standard?.().has(name))
        return fail(422, "standard_plugin", `${name} ships with Tansu and cannot be uninstalled`);
      const version = dependencies()[name];
      if (!version) return fail(404, "not_installed", `${name} is not installed`);
      if (state !== "idle" || readPendingChange(dir))
        return fail(409, "change_pending", "another plugin change is running or waits for a restart");
      state = "busy";
      let outcome: UninstallOutcome = fail(500, "internal", "the uninstall stopped unexpectedly");
      try {
        outcome = await remove(name, version);
        return outcome;
      } finally {
        state = outcome.ok ? "done" : "idle";
      }
    },

    async install(name, version = "latest") {
      const refused = invalid(name, version);
      if (refused) return refused;
      if (state !== "idle" || readPendingChange(dir))
        return fail(409, "change_pending", "another plugin change is running or waits for a restart");
      state = "busy";
      let outcome: InstallOutcome = fail(500, "internal", "the install stopped unexpectedly");
      try {
        outcome = await run(name as string, version as string);
        return outcome;
      } finally {
        state = outcome.ok ? "done" : "idle";
      }
    },
  };

  // The packages npm installed under `dir`, with their exact versions.
  function dependencies(): Record<string, string> {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { dependencies?: unknown };
      return typeof pkg.dependencies === "object" && pkg.dependencies !== null
        ? (pkg.dependencies as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  }

  async function remove(name: string, version: string): Promise<UninstallOutcome> {
    snapshotTree(dir);
    const undo = async (outcome: Refusal): Promise<Refusal> => {
      try {
        await restoreTree(dir, npm);
      } catch (error) {
        warn("plugin rollback failed", { package: name, version, reason: message(error) });
        return fail(500, "rollback_failed", "the uninstall failed and the previous plugins could not be restored");
      }
      return outcome;
    };
    try {
      await npm(["uninstall", ...npmFlags(dir), name]);
    } catch (error) {
      warn("plugin uninstall failed", { package: name, version, reason: message(error) });
      return undo(fail(502, "uninstall_failed", `npm could not uninstall ${name}`));
    }
    try {
      await options.backup();
    } catch (error) {
      warn("backup before plugin change failed", { package: name, version, reason: message(error) });
      return undo(fail(500, "backup_failed", "the database backup failed, so the change was undone"));
    }
    writePendingChange(dir, {
      package: name,
      version,
      at: now().toISOString(),
      rolledBack: false,
      action: "uninstall",
    });
    log(JSON.stringify({ level: "info", message: "plugin uninstalled; restarting", package: name, version }));
    return { ok: true, package: name, version };
  }

  async function run(name: string, version: string): Promise<InstallOutcome> {
    const fetched = await packument(name);
    if ("failed" in fetched) return fetched.failed;
    const { doc } = fetched;
    const exact = resolveVersion(doc, version);
    if (!exact) return fail(404, "version_not_found", `${name} has no version matching ${version}`);
    const manifest = (doc.versions as Record<string, unknown>)[exact];
    const checked =
      typeof manifest === "object" && manifest !== null && (manifest as { name?: unknown }).name === name
        ? candidate(manifest as Record<string, unknown>)
        : ({ ok: false, reason: "the registry metadata is not a package" } as const);
    if (!checked.ok) return fail(422, "plugin_rejected", checked.reason);
    return apply(name, exact, checked.pluginId);
  }
}

/**
 * The admin's install routes. POST /_tansu/plugins/install `{ name, version? }`
 * answers 202 on success and then calls `restart`, which ends this process
 * so the supervisor starts it again with the new plugin. POST
 * /_tansu/plugins/install/check takes the same body and installs nothing.
 * POST /_tansu/plugins/uninstall `{ name }` removes an installed package the
 * same way, keeping its data, and restarts.
 * GET /_tansu/plugins lists what this process loaded.
 */
export function installRoutes(
  api: Hono<ApiEnv>,
  installer: Installer,
  restart: () => void,
  loaded: () => readonly LoadedPluginRow[] = () => [],
): void {
  // The dry run of POST /_tansu/plugins/install: same body, nothing installed.
  api.post("/_tansu/plugins/install/check", requireRole("admin"), async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const { name, version } = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    const outcome = await installer.check(name, version ?? "latest");
    if (!outcome.ok) {
      const { status, code, message: text, fields } = outcome;
      return c.json({ error: { code, message: text, ...(fields ? { fields } : {}) } }, status);
    }
    const { ok: _, ...answer } = outcome;
    return c.json(answer);
  });
  api.post("/_tansu/plugins/uninstall", requireRole("admin"), async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const { name } = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    const outcome = await installer.uninstall(name);
    if (!outcome.ok) {
      const { status, code, message: text, fields } = outcome;
      return c.json({ error: { code, message: text, ...(fields ? { fields } : {}) } }, status);
    }
    setImmediate(restart);
    return c.json({ package: outcome.package, version: outcome.version, restarting: true }, 202);
  });
  // The plugins this process loaded, for the dialog's result after a restart.
  api.get("/_tansu/plugins", requireRole("admin"), (c) => c.json({ plugins: loaded() }));

  api.post("/_tansu/plugins/install", requireRole("admin"), async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const { name, version } = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    const outcome = await installer.install(name, version ?? "latest");
    if (!outcome.ok) {
      const { status, code, message: text, fields } = outcome;
      return c.json({ error: { code, message: text, ...(fields ? { fields } : {}) } }, status);
    }
    setImmediate(restart);
    return c.json(
      { package: outcome.package, version: outcome.version, pluginId: outcome.pluginId, restarting: true },
      202,
    );
  });
}

/** What is wrong with the package's `ui.css`, if it declares one: `checkPageCss`, or the file missing. */
export function pageCssProblems(
  packageDir: string,
  manifest: Record<string, unknown> | null,
  pluginId: string,
): string[] {
  const css = ((manifest?.tansu as { ui?: { css?: unknown } } | undefined)?.ui ?? {}).css;
  if (typeof css !== "string") return [];
  let text: string;
  try {
    text = readFileSync(join(packageDir, css), "utf8");
  } catch {
    return [`${css}: not found in the package`];
  }
  return checkPageCss(text, pluginId).map((problem) => `${css}: ${problem}`);
}
