import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Mirror of migrations/0003_settings.sql. */
export const settings = sqliteTable(
  "_tansu_settings",
  {
    owner: text("owner").notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.owner, table.key] })],
);
