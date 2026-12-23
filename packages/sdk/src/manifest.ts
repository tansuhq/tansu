import semver from "semver";
import { z } from "zod";

// The "tansu" field of a plugin's package.json, manifest version 1
// (docs/plugin-api.md, Manifest; ADR 0003). Read without running plugin code.

const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Ids the core keeps for itself: they name routes, tables and namespaces. */
export const RESERVED_PLUGIN_IDS = ["tansu", "core", "api", "p", "plugins", "mcp"] as const;

export const PluginIdSchema = z
  .string()
  .min(2)
  .max(32)
  .regex(KEBAB, "kebab-case: lower-case letters and digits, words joined by single hyphens, starting with a letter")
  .refine((id) => !(RESERVED_PLUGIN_IDS as readonly string[]).includes(id), "this id is reserved for the core");

/** `name@major`: `asset-balances@1`, `expenses.ingest@1`. */
export const ContractIdSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*@[1-9][0-9]*$/,
    "a contract id is name@major, such as asset-balances@1",
  );

export const PLUGIN_KINDS = ["domain", "analysis", "connector", "country-pack", "theme"] as const;
export const RUNTIMES = ["node", "workerd"] as const;
export const ROLES = ["admin", "editor", "viewer"] as const;

/** A path inside the package: relative, forward slashes, never leaving it. */
export const PackagePathSchema = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      !/^[A-Za-z]:/.test(path) &&
      path.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    "a relative path inside the package, with forward slashes and no '.' or '..' segments",
  );

export const SemverRangeSchema = z
  .string()
  .min(1)
  .refine((range) => semver.validRange(range) !== null, "a semver range, such as ^1.0.0");

const I18N_KEY = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*):[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
const I18nKeySchema = z.string().regex(I18N_KEY, "an i18n key, <plugin id>:<path>");

const unique = <T extends z.ZodType>(item: T) =>
  z.array(item).refine((items) => new Set(items).size === items.length, "no duplicates");

const PageSchema = z
  .strictObject({
    id: z.string().regex(KEBAB, "a kebab-case page id"),
    title: I18nKeySchema,
    spec: PackagePathSchema.optional(),
    module: PackagePathSchema.optional(),
    role: z.enum(ROLES).optional(),
  })
  .refine((page) => (page.spec === undefined) !== (page.module === undefined), {
    message: "a page has either spec or module, not both",
  });

const WidgetSchema = z.strictObject({
  id: z.string().regex(KEBAB, "a kebab-case widget id"),
  title: I18nKeySchema,
  spec: PackagePathSchema,
  size: z.strictObject({ w: z.int().min(1).max(12), h: z.int().min(1).max(6) }),
});

const NavSchema = z.strictObject({
  page: z.string(),
  icon: z.string().regex(KEBAB, "an icon name from @tansuhq/ui's icon set"),
  weight: z.int().min(0).max(100),
  group: I18nKeySchema.optional(),
});

const UiSchema = z.strictObject({
  sdk: SemverRangeSchema.optional(),
  /** The custom pages' stylesheet, its utilities scoped to the plugin (ADR 0028). */
  css: PackagePathSchema.optional(),
  pages: z.array(PageSchema).optional(),
  widgets: z.array(WidgetSchema).optional(),
  nav: z.array(NavSchema).optional(),
});

const ThemeSchema = z.strictObject({
  css: PackagePathSchema,
  palette: PackagePathSchema,
  fonts: z.array(PackagePathSchema).optional(),
  modes: unique(z.enum(["light", "dark"])).min(1),
});

const ManifestObjectSchema = z.strictObject({
  manifest: z.literal(1),
  id: PluginIdSchema,
  kind: z.enum(PLUGIN_KINDS),
  provides: unique(ContractIdSchema).optional(),
  requires: unique(ContractIdSchema).optional(),
  optional: unique(ContractIdSchema).optional(),
  runtimes: unique(z.enum(RUNTIMES)).min(1).optional(),
  configSchema: PackagePathSchema.optional(),
  migrations: PackagePathSchema.optional(),
  locales: PackagePathSchema.optional(),
  ui: UiSchema.optional(),
  theme: ThemeSchema.optional(),
});

const WITH_TABLES = new Set(["domain", "analysis", "connector"]);
const THEME_FIELDS = new Set(["manifest", "id", "kind", "theme", "locales"]);

export const PluginManifestSchema = ManifestObjectSchema.superRefine((m, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });

  if (m.kind === "theme") {
    if (!m.theme) issue(["theme"], "a theme plugin declares theme");
    for (const key of Object.keys(m))
      if (!THEME_FIELDS.has(key)) issue([key], "a theme plugin has no code: only id, kind, theme and locales");
    return;
  }
  if (m.theme) issue(["theme"], "only a theme plugin declares theme");
  if (!m.runtimes) issue(["runtimes"], "declare where the plugin runs: node, workerd or both");
  if (m.migrations && !WITH_TABLES.has(m.kind))
    issue(["migrations"], "only domain, analysis and connector plugins have tables");

  // `provides` with `optional` is allowed: a plugin may read every provider
  // of a multi contract, itself included. The core refuses it for a single one.
  const own = m.requires ?? [];
  for (const id of new Set([...(m.provides ?? []), ...(m.optional ?? [])]))
    if (own.includes(id)) issue(["requires"], `${id} is listed in requires, and again in provides or optional`);

  if (!m.ui) return;
  const pages = m.ui.pages ?? [];
  const pageIds = pages.map((page) => page.id);
  pageIds.forEach((id, index) => {
    if (pageIds.indexOf(id) !== index) issue(["ui", "pages", index, "id"], `page id ${id} is used twice`);
  });
  const widgetIds = (m.ui.widgets ?? []).map((widget) => widget.id);
  widgetIds.forEach((id, index) => {
    if (widgetIds.indexOf(id) !== index) issue(["ui", "widgets", index, "id"], `widget id ${id} is used twice`);
  });
  (m.ui.nav ?? []).forEach((entry, index) => {
    if (!pageIds.includes(entry.page)) issue(["ui", "nav", index, "page"], `no page with id ${entry.page}`);
  });
  if (m.ui.css && !pages.some((page) => page.module))
    issue(["ui", "css"], "ui.css styles custom pages: the plugin has none");
  if (pages.some((page) => page.module) && !m.ui.sdk)
    issue(["ui", "sdk"], "a custom page needs ui.sdk, the @tansuhq/ui range it was built against");

  // Every string is in the plugin's own namespace.
  const keys: [(string | number)[], string][] = [
    ...pages.map((page, i): [(string | number)[], string] => [["ui", "pages", i, "title"], page.title]),
    ...(m.ui.widgets ?? []).map((w, i): [(string | number)[], string] => [["ui", "widgets", i, "title"], w.title]),
    ...(m.ui.nav ?? []).flatMap((n, i): [(string | number)[], string][] =>
      n.group ? [[["ui", "nav", i, "group"], n.group]] : [],
    ),
  ];
  for (const [path, key] of keys)
    if (I18N_KEY.exec(key)?.[1] !== m.id) issue(path, `i18n keys start with the plugin id: ${m.id}:…`);
});

export type PluginManifest = z.infer<typeof PluginManifestSchema>;
export type PluginKind = (typeof PLUGIN_KINDS)[number];
export type Runtime = (typeof RUNTIMES)[number];

/** Every file and directory the manifest references, relative to the package root. */
export function referencedPaths(manifest: PluginManifest): { path: string; type: "file" | "dir"; field: string }[] {
  const refs: { path: string; type: "file" | "dir"; field: string }[] = [];
  const file = (field: string, path: string | undefined) => {
    if (path) refs.push({ path, type: "file", field });
  };
  const dir = (field: string, path: string | undefined) => {
    if (path) refs.push({ path, type: "dir", field });
  };
  file("configSchema", manifest.configSchema);
  dir("migrations", manifest.migrations);
  dir("locales", manifest.locales);
  file("ui.css", manifest.ui?.css);
  manifest.ui?.pages?.forEach((page, i) => {
    file(`ui.pages[${i}].spec`, page.spec);
    file(`ui.pages[${i}].module`, page.module);
  });
  manifest.ui?.widgets?.forEach((widget, i) => {
    file(`ui.widgets[${i}].spec`, widget.spec);
  });
  if (manifest.theme) {
    file("theme.css", manifest.theme.css);
    file("theme.palette", manifest.theme.palette);
    manifest.theme.fonts?.forEach((font, i) => {
      file(`theme.fonts[${i}]`, font);
    });
  }
  return refs;
}
