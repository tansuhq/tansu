import { sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Mirror of migrations/0002_plugins.sql. */
export const plugins = sqliteTable("_tansu_plugins", {
  packageName: text("package_name").primaryKey(),
  pluginId: text("plugin_id"),
  version: text("version"),
  source: text("source", { enum: ["standard", "installed"] }).notNull(),
  state: text("state", { enum: ["ready", "disabled"] }).notNull(),
  reason: text("reason"),
  updatedAt: text("updated_at").notNull(),
});
