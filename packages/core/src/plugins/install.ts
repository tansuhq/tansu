import { PluginManifestSchema, type Runtime } from "@tansuhq/sdk";
import semver from "semver";

// The portable half of the install pipeline (ADR 0022, step 1): which
// requests are acceptable, which published version they mean, and whether
// that version's manifest, read from the registry metadata, may be
// installed. The platform half fetches, runs npm and scans.

// npm's rules for a new package name: lowercase, URL-safe, at most 214
// characters, no leading dot or underscore, one optional scope. A leading
// hyphen, which npm allows, is refused too: npm would read the argument as a flag. Anything
// else (a URL, a git or file spec, a path, a name with a version) is refused,
// so npm can only ever read the request as a registry package.
const NAME = /^(?:@[a-z0-9~][a-z0-9-._~]*\/)?[a-z0-9~][a-z0-9-._~]*$/;
const RESERVED_NAMES = new Set(["node_modules", "favicon.ico"]);

/** Whether `name` is a package name npm can only resolve against the registry. */
export function isRegistryName(name: string): boolean {
  return name.length <= 214 && NAME.test(name) && !RESERVED_NAMES.has(name);
}

const TAG = /^[a-z][a-z0-9._-]*$/i;

/** Whether `spec` is an exact version, a semver range or a dist-tag: never a location. */
export function isVersionSpec(spec: string): boolean {
  if (semver.valid(spec)) return true;
  if (TAG.test(spec)) return true;
  // A range npm would accept but that names a location ("1 || ./x") fails validRange.
  return /^[\d\s.x*^~<>=|-]+$/i.test(spec) && semver.validRange(spec) !== null;
}

/** The registry document for `name`; a scope's slash is escaped as npm does. */
export function packumentUrl(registry: string, name: string): string {
  return `${registry}${name.replaceAll("/", "%2f")}`;
}

type Packument = { "dist-tags"?: Record<string, string>; versions?: Record<string, unknown> };

/** The published version `spec` names: itself, the highest in its range, or its dist-tag's target. */
export function resolveVersion(packument: Packument, spec: string): string | null {
  const versions = Object.keys(packument.versions ?? {});
  const published = (version: string | undefined) => (version && versions.includes(version) ? version : null);
  if (semver.valid(spec)) return published(spec);
  const tagged = packument["dist-tags"]?.[spec];
  if (tagged !== undefined) return published(tagged);
  if (TAG.test(spec)) return null;
  return semver.maxSatisfying(versions, spec, { includePrerelease: false });
}

export type InstalledPlugin = { packageName: string; pluginId: string | null; provides: readonly string[] };

export type CandidateCheck = { ok: true; pluginId: string } | { ok: false; reason: string };

/**
 * The checks the loader makes at boot, made before install against one
 * version's registry document: the manifest schema, `engines.tansu`,
 * `runtimes`, known contracts, every `requires` met by a ready plugin, an id no other package holds, and no declared native build.
 */
export function checkInstallCandidate(
  doc: Record<string, unknown>,
  options: {
    coreVersion: string;
    runtime: Runtime;
    contracts: ReadonlySet<string>;
    installed: readonly InstalledPlugin[];
  },
): CandidateCheck {
  const fail = (reason: string): CandidateCheck => ({ ok: false, reason });
  const parsed = PluginManifestSchema.safeParse(doc.tansu);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return fail(
      `invalid manifest: ${first && doc.tansu !== undefined ? `${["tansu", ...first.path].join(".")}: ${first.message}` : "no manifest"}`,
    );
  }
  const manifest = parsed.data;
  const range = (doc.engines as Record<string, unknown> | undefined)?.tansu;
  if (typeof range !== "string" || semver.validRange(range) === null)
    return fail("engines.tansu is missing or not a semver range");
  if (!semver.satisfies(options.coreVersion, range, { includePrerelease: true }))
    return fail(`engines.tansu ${range} excludes this core (${options.coreVersion})`);
  if (manifest.kind !== "theme" && !manifest.runtimes?.includes(options.runtime))
    return fail(`runtimes does not include ${options.runtime}`);
  const declared = [...(manifest.provides ?? []), ...(manifest.requires ?? [])];
  const unknown = declared.find((id) => !options.contracts.has(id));
  if (unknown) return fail(`${unknown} is not a contract this core knows`);
  // An upgrade replaces the installed copy, so its own old entry does not count.
  const others = options.installed.filter((plugin) => plugin.packageName !== doc.name);
  const holder = others.find((plugin) => plugin.pluginId === manifest.id);
  if (holder) return fail(`plugin id ${manifest.id} is taken by ${holder.packageName}`);
  const provided = new Set(others.flatMap((plugin) => plugin.provides));
  const missing = (manifest.requires ?? []).find((id) => !provided.has(id));
  if (missing) return fail(`requires ${missing}, which no installed plugin provides`);
  if (doc.gypfile === true) return fail("the package builds native code");
  return { ok: true, pluginId: manifest.id };
}

export type CandidateDetails = {
  pluginId: string;
  kind: string;
  /** `engines.tansu`, or null when missing. */
  engines: string | null;
  enginesSatisfied: boolean;
  provides: string[];
  requires: { contract: string; satisfied: boolean }[];
};

/**
 * What the install dialog shows about one version before install: the
 * manifest's id and kind, `engines.tansu` against this core, and each
 * `requires` against the ready plugins. Null when the manifest is invalid.
 * Whether it may be installed is `checkInstallCandidate`'s answer.
 */
export function candidateDetails(
  doc: Record<string, unknown>,
  options: { coreVersion: string; installed: readonly InstalledPlugin[] },
): CandidateDetails | null {
  const parsed = PluginManifestSchema.safeParse(doc.tansu);
  if (!parsed.success) return null;
  const manifest = parsed.data;
  const range = (doc.engines as Record<string, unknown> | undefined)?.tansu;
  const engines = typeof range === "string" && semver.validRange(range) !== null ? range : null;
  const provided = new Set(
    options.installed.filter((plugin) => plugin.packageName !== doc.name).flatMap((plugin) => plugin.provides),
  );
  return {
    pluginId: manifest.id,
    kind: manifest.kind,
    engines,
    enginesSatisfied: engines !== null && semver.satisfies(options.coreVersion, engines, { includePrerelease: true }),
    provides: [...(manifest.provides ?? [])],
    requires: (manifest.requires ?? []).map((contract) => ({ contract, satisfied: provided.has(contract) })),
  };
}
