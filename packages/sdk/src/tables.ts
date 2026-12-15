import { sqliteTable } from "drizzle-orm/sqlite-core";
import { PluginIdSchema } from "./manifest.ts";

/** The table-name prefix for a plugin: its id with `-` replaced by `_`. */
export function tablePrefix(pluginId: string): string {
  return PluginIdSchema.parse(pluginId).replaceAll("-", "_");
}

/**
 * `sqliteTable` with the plugin's prefix: `tables("savings-goals")("goals", …)`
 * defines `savings_goals_goals` (docs/plugin-api.md, Storage).
 */
export function tables(pluginId: string): typeof sqliteTable {
  const prefix = tablePrefix(pluginId);
  return ((name: string, ...rest: unknown[]) => {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`tables: "${name}" is not a lower-case snake_case name`);
    return (sqliteTable as (...args: unknown[]) => unknown)(`${prefix}_${name}`, ...rest);
  }) as typeof sqliteTable;
}
