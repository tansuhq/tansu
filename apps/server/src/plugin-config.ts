import {
  type ApiEnv,
  type Database,
  type PluginConfig,
  type PluginHost,
  readPluginConfig,
  requireRole,
  validateConfig,
  writePluginConfig,
} from "@tansuhq/core";
import { type ConfigSchema, checkConfigSchema, type PluginManifest, visibleConfigSchema } from "@tansuhq/sdk";
import type { Hono } from "hono";
import { packageReader } from "./specs.ts";

// Plugin settings (M1-22, docs/plugin-api.md, Configuration): each ready
// plugin's config.schema.json is read and checked against the dialect once
// at boot; GET and PUT /api/_tansu/plugins/:id/config read and write the
// values. A field is visible from its x-tansu-role (default admin); only an
// admin writes. A save reaches the plugin as api.config and config.changed,
// with no restart.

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

const pick = (config: PluginConfig, schema: ConfigSchema): PluginConfig =>
  Object.fromEntries(Object.entries(config).filter(([name]) => name in schema.properties));

const fail = (code: string, message: string, extra: Record<string, unknown> = {}) => ({
  error: { code, message, ...extra },
});

export function pluginConfigRoutes(
  api: Hono<ApiEnv>,
  {
    db,
    schemas,
    host,
    now = () => new Date(),
  }: { db: Database; schemas: ConfigSchemas; host: Pick<PluginHost, "setConfig">; now?: () => Date },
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
    return c.json({ schema, config: pick(await readPluginConfig(db, id), schema) });
  });

  api.put("/_tansu/plugins/:id/config", requireRole("admin"), async (c) => {
    const id = c.req.param("id");
    const entry = schemaFor(id);
    if (!entry) return c.json(fail("not_found", "no such plugin, or it has no settings"), 404);
    if (!entry.ok) return c.json(fail("invalid_schema", entry.reason), 409);
    const body: unknown = await c.req.json().catch(() => undefined);
    const fields = validateConfig(entry.schema, body);
    if (Object.keys(fields).length > 0)
      return c.json(fail("validation", "some settings are not valid", { fields }), 422);
    const config = body as PluginConfig;
    await writePluginConfig(db, id, config, now());
    await host.setConfig(id, config);
    return c.json({ config });
  });
}
