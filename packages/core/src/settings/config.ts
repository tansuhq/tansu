import { and, eq } from "drizzle-orm";
import type { Database } from "../database.ts";
import { settings } from "./schema.ts";

// A plugin's settings: validated against its config.schema.json (already
// checked against the dialect by checkConfigSchema), stored as JSON in
// _tansu_settings, and handed to the plugin as api.config.

export type PluginConfig = Record<string, unknown>;

/** The value check is the SDK's, so the harness refuses what a server refuses (M2-28). */
export { type FieldErrors, validateConfig } from "@tansuhq/sdk";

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
