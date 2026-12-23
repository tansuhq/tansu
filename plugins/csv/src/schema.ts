import { tables } from "@tansuhq/sdk";
import type { Mapping } from "@tansuhq/sdk/tabular";
import { integer, text } from "drizzle-orm/sqlite-core";

// The Drizzle definition of the table: it mirrors migrations/, which a test checks.

export const sources = tables("csv")("sources", {
  id: integer().primaryKey({ autoIncrement: true }),
  name: text().notNull(),
  nameKey: text("name_key").notNull().unique(),
  mapping: text({ mode: "json" }).$type<Mapping>().notNull(),
  fileName: text("file_name").notNull(),
  importedAt: text("imported_at").notNull(),
  rowCount: integer("row_count").notNull().default(0),
});
