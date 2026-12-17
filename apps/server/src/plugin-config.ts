import {
  type ApiEnv,
  type Database,
  type FieldErrors,
  type PluginConfig,
  type PluginHost,
  readPluginConfig,
  requireRole,
  validateConfig,
  writePluginConfig,
} from "@tansuhq/core";
import {
  type ConfigSchema,
  checkConfigSchema,
  type PluginManifest,
  secretFields,
  visibleConfigSchema,
} from "@tansuhq/sdk";
import type { Hono } from "hono";
import type { Redactor } from "./redact.ts";
import { packageReader } from "./specs.ts";

// Plugin settings (M1-22, docs/plugin-api.md, Configuration): each ready
// plugin's config.schema.json is read and checked against the dialect once
// at boot; GET and PUT /api/_tansu/plugins/:id/config read and write the
// values. A field is visible from its x-tansu-role (default admin); an
// editor or an admin saves the fields their role sees, and the others keep
// their stored values. An x-tansu-secret field is write-only (M2-14): GET
// says whether it is set, a save without it keeps it, null clears it. A save
// reaches the plugin as api.config and config.changed, with no restart.
// Stored settings are checked again at boot against the current schema
// (M2-26): a field an upgrade made invalid reaches the plugin as its
// default, or not at all, and is listed for the admin until the next save.

export type SchemaSource = { id: string; dir: string; manifest: PluginManifest };
export type ConfigSchemas = ReadonlyMap<string, { ok: true; schema: ConfigSchema } | { ok: false; reason: string }>;

export function readConfigSchemas(sources: readonly SchemaSource[], log: (line: string) => void): ConfigSchemas {
  const schemas = new Map<string, { ok: true; schema: ConfigSchema } | { ok: false; reason: string }>();
  for (const { id, dir, manifest } of sources) {
    if (!manifest.configSchema) continue;
    let reason: string;
    try {
      const schema = packageReader(dir)(manifest.configSchema);
      const problems = checkConfigSchema(schema);
      if (problems.length === 0) {
        schemas.set(id, { ok: true, schema: schema as ConfigSchema });
        continue;
      }
      reason = problems.map((p) => `${p.path}: ${p.message}`).join("; ");
    } catch (error) {
      reason = `${manifest.configSchema}: ${(error as Error).message}`;
    }
    schemas.set(id, { ok: false, reason });
    log(JSON.stringify({ level: "warn", message: "settings disabled", plugin: id, reason }));
  }
  return schemas;
}

/**
 * Stored settings as the plugin reads them, after an upgrade may have changed
 * its schema: a field that fails the schema becomes its `default`, or is left
 * out, and a field the schema no longer has is left out. `invalid` lists each,
 * by path, with the reason (an i18n key). The stored row is never touched:
 * the next save replaces it.
 */
export function effectiveConfig(
  schema: ConfigSchema,
  stored: PluginConfig,
): { config: PluginConfig; invalid: FieldErrors } {
  const invalid: FieldErrors = {};
  for (const name of Object.keys(stored)) if (!(name in schema.properties)) invalid[name] = "validation.unknown";
  for (const [path, reason] of Object.entries(validateConfig(schema, stored)))
    if (topField(path) in schema.properties) invalid[path] ??= reason;
  const dropped = new Set(Object.keys(invalid).map(topField));
  const config: Record<string, unknown> = Object.fromEntries(
    Object.entries(stored).filter(([name]) => !dropped.has(name)),
  );
  for (const name of dropped) {
    const fallback = schema.properties[name]?.default;
    if (fallback !== undefined) config[name] = fallback;
  }
  return { config, invalid };
}

const topField = (path: string) => path.split(".")[0] ?? "";

/**
 * Boot's pass over every plugin's stored settings: what each plugin reads, and
 * the plugins whose stored settings no longer fit, logged by field name only.
 * A plugin whose schema did not load reads what is stored, as before.
 */
export function revalidateStored(
  schemas: ConfigSchemas,
  stored: ReadonlyMap<string, PluginConfig>,
  log: (line: string) => void,
): { configs: Map<string, PluginConfig>; review: Map<string, FieldErrors> } {
  const configs = new Map(stored);
  const review = new Map<string, FieldErrors>();
  for (const [id, config] of stored) {
    const entry = schemas.get(id);
    if (!entry?.ok) continue;
    const { config: effective, invalid } = effectiveConfig(entry.schema, config);
    configs.set(id, effective);
    if (Object.keys(invalid).length === 0) continue;
    review.set(id, invalid);
    log(
      JSON.stringify({
        level: "warn",
        message: "stored settings no longer fit the schema: defaults apply until an admin saves them",
        plugin: id,
        fields: Object.keys(invalid),
      }),
    );
  }
  return { configs, review };
}

/** The invalid fields a role may read about: those it sees, and for an admin the removed ones too. */
export function visibleInvalid(invalid: FieldErrors, schema: ConfigSchema, visible: ConfigSchema, admin: boolean) {
  return Object.fromEntries(
    Object.entries(invalid).filter(([path]) => {
      const top = topField(path);
      return top in visible.properties || (admin && !(top in schema.properties));
    }),
  );
}

/** What a role may read: its visible fields, secrets left out and reported as set or not. */
export function readableConfig(
  config: PluginConfig,
  visible: ConfigSchema,
): { config: PluginConfig; secrets: Record<string, boolean> } {
  const secrets = secretFields(visible);
  return {
    config: Object.fromEntries(
      Object.entries(config).filter(([name]) => name in visible.properties && !secrets.includes(name)),
    ),
    secrets: Object.fromEntries(secrets.map((name) => [name, typeof config[name] === "string"])),
  };
}

/**
 * The settings after a save by a role that sees `visible` of `schema`: hidden
 * fields keep their stored values, visible ones take the body's (absent means
 * unset), except a secret, which an absent field keeps and `null` clears. A
 * stored field the schema no longer has is dropped.
 */
export function mergeConfig(
  stored: PluginConfig,
  body: PluginConfig,
  schema: ConfigSchema,
  visible: ConfigSchema,
): PluginConfig {
  const secrets = new Set(secretFields(visible));
  const merged: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(stored)) {
    if (!(name in schema.properties)) continue;
    if (!(name in visible.properties) || (secrets.has(name) && !(name in body))) merged[name] = value;
  }
  for (const [name, value] of Object.entries(body)) if (!(secrets.has(name) && value === null)) merged[name] = value;
  return merged;
}

const fail = (code: string, message: string, extra: Record<string, unknown> = {}) => ({
  error: { code, message, ...extra },
});

export function pluginConfigRoutes(
  api: Hono<ApiEnv>,
  {
    db,
    schemas,
    host,
    redactor,
    review,
    now = () => new Date(),
  }: {
    db: Database;
    schemas: ConfigSchemas;
    host: Pick<PluginHost, "setConfig">;
    /** Each plugin's invalid stored fields, as boot found them; a save replaces its entry. */
    review?: Map<string, FieldErrors>;
    /** Learns a saved secret before the plugin sees it, so the plugin cannot log it either. */
    redactor?: Pick<Redactor, "update">;
    now?: () => Date;
  },
): void {
  const schemaFor = (id: string) => schemas.get(id);

  api.get("/_tansu/plugins/:id/config", requireRole("viewer"), async (c) => {
    const id = c.req.param("id");
    const entry = schemaFor(id);
    if (!entry) return c.json(fail("not_found", "no such plugin, or it has no settings"), 404);
    if (!entry.ok) return c.json(fail("invalid_schema", entry.reason), 409);
    const role = c.get("user")?.role ?? "viewer";
    const schema = visibleConfigSchema(entry.schema, role);
    if (Object.keys(schema.properties).length === 0)
      return c.json(fail("forbidden", "none of these settings is visible to your role"), 403);
    c.header("Cache-Control", "no-store");
    const { config, invalid } = effectiveConfig(entry.schema, await readPluginConfig(db, id));
    return c.json({
      schema,
      ...readableConfig(config, schema),
      invalid: visibleInvalid(invalid, entry.schema, schema, role === "admin"),
    });
  });

  api.put("/_tansu/plugins/:id/config", requireRole("editor"), async (c) => {
    const id = c.req.param("id");
    const entry = schemaFor(id);
    if (!entry) return c.json(fail("not_found", "no such plugin, or it has no settings"), 404);
    if (!entry.ok) return c.json(fail("invalid_schema", entry.reason), 409);
    const role = c.get("user")?.role ?? "viewer";
    const visible = visibleConfigSchema(entry.schema, role);
    if (Object.keys(visible.properties).length === 0)
      return c.json(fail("forbidden", "none of these settings is visible to your role"), 403);
    const body: unknown = await c.req.json().catch(() => undefined);
    if (typeof body !== "object" || body === null || Array.isArray(body))
      return c.json(fail("validation", "some settings are not valid", { fields: { "": "validation.type" } }), 422);
    const hidden = Object.keys(body).filter((name) => name in entry.schema.properties && !(name in visible.properties));
    if (hidden.length > 0)
      return c.json(fail("forbidden", "some of these settings are not visible to your role", { fields: hidden }), 403);
    const config = mergeConfig(await readPluginConfig(db, id), body as PluginConfig, entry.schema, visible);
    // Only what this role sees and sends is checked: a hidden field stays as it was stored.
    const fields = Object.fromEntries(
      Object.entries(validateConfig(entry.schema, config)).filter(
        ([path]) =>
          (path.split(".")[0] ?? "") in visible.properties || !((path.split(".")[0] ?? "") in entry.schema.properties),
      ),
    );
    if (Object.keys(fields).length > 0)
      return c.json(fail("validation", "some settings are not valid", { fields }), 422);
    redactor?.update(id, entry.schema, config);
    await writePluginConfig(db, id, config, now());
    // A hidden field this role could not fix stays invalid: the plugin still reads its default.
    const effective = effectiveConfig(entry.schema, config);
    if (Object.keys(effective.invalid).length > 0) review?.set(id, effective.invalid);
    else review?.delete(id);
    await host.setConfig(id, effective.config);
    return c.json({
      ...readableConfig(effective.config, visible),
      invalid: visibleInvalid(effective.invalid, entry.schema, visible, role === "admin"),
    });
  });
}
