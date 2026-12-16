import { type OutputUnit, Validator } from "@cfworker/json-schema";
import type { ConfigFieldSchema, ConfigSchema } from "@tansuhq/sdk";
import { and, eq } from "drizzle-orm";
import type { Database } from "../database.ts";
import { settings } from "./schema.ts";

// A plugin's settings: validated against its config.schema.json (already
// checked against the dialect by checkConfigSchema), stored as JSON in
// _tansu_settings, and handed to the plugin as api.config.

export type PluginConfig = Record<string, unknown>;

/** Field path (`target`, `link.url`, `tags.2`) → an i18n key in the shell's namespace. */
export type FieldErrors = Record<string, string>;

const KEYWORD_KEYS: Record<string, string> = {
  type: "validation.type",
  required: "validation.required",
  enum: "validation.choice",
  minimum: "validation.tooSmall",
  maximum: "validation.tooLarge",
  minLength: "validation.tooShort",
  maxLength: "validation.tooLong",
  minItems: "validation.tooFew",
  maxItems: "validation.tooMany",
  pattern: "validation.pattern",
  format: "validation.format",
  false: "validation.unknown",
};

const fieldOf = (unit: OutputUnit): string | null => {
  const path = unit.instanceLocation.replace(/^#\/?/, "").split("/").filter(Boolean).join(".");
  if (unit.keyword === "required") {
    // `Instance does not have required property "name".`
    const name = /"([^"]+)"/.exec(unit.error)?.[1];
    return name ? (path ? `${path}.${name}` : name) : null;
  }
  return path || null;
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** `format: "month"` is the dialect's own (YYYY-MM): JSON Schema validators ignore it. */
function checkMonths(schema: ConfigFieldSchema, value: unknown, path: string, errors: FieldErrors): void {
  if (schema.type === "string" && schema.format === "month" && typeof value === "string" && !MONTH.test(value)) {
    errors[path] ??= "validation.format";
  } else if (schema.type === "object" && schema.properties && typeof value === "object" && value !== null) {
    for (const [name, field] of Object.entries(schema.properties))
      checkMonths(field, (value as Record<string, unknown>)[name], path ? `${path}.${name}` : name, errors);
  } else if (schema.type === "array" && schema.items && Array.isArray(value)) {
    for (const [index, item] of value.entries()) checkMonths(schema.items, item, `${path}.${index}`, errors);
  }
}

/** The field errors of `value` against `schema`, empty when it is valid. Keys are the shell's i18n keys. */
export function validateConfig(schema: ConfigSchema, value: unknown): FieldErrors {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { "": "validation.type" };
  const result = new Validator(schema as object, "2020-12", false).validate(value);
  const errors: FieldErrors = {};
  for (const unit of result.errors) {
    const key = KEYWORD_KEYS[unit.keyword];
    const field = fieldOf(unit);
    // Container units ("properties", "items") only repeat what their leaves say.
    if (!key || field === null || field in errors) continue;
    errors[field] = key;
  }
  checkMonths(schema, value, "", errors);
  return errors;
}

const CONFIG_KEY = "config";

export async function readPluginConfig(db: Database, pluginId: string): Promise<PluginConfig> {
  const row = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, pluginId), eq(settings.key, CONFIG_KEY)))
    .get();
  return row ? (JSON.parse(row.value) as PluginConfig) : {};
}

/** Every stored plugin configuration, by plugin id. */
export async function readPluginConfigs(db: Database): Promise<Map<string, PluginConfig>> {
  const rows = await db.select().from(settings).where(eq(settings.key, CONFIG_KEY)).all();
  return new Map(rows.map((row) => [row.owner, JSON.parse(row.value) as PluginConfig]));
}

export async function writePluginConfig(db: Database, pluginId: string, config: PluginConfig, at: Date): Promise<void> {
  const value = JSON.stringify(config);
  const updatedAt = at.toISOString();
  await db
    .insert(settings)
    .values({ owner: pluginId, key: CONFIG_KEY, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } });
}
