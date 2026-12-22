import { tables } from "@tansuhq/sdk";
import { integer, text } from "drizzle-orm/sqlite-core";

// The Drizzle definition of each table: it mirrors migrations/, which a test
// checks. The constraints that only SQLite enforces are in the SQL.

const table = tables("expenses");

export const categories = table("categories", {
  /** Also the creation order: ids are never reused. */
  id: integer().primaryKey({ autoIncrement: true }),
  name: text().notNull(),
  nameKey: text("name_key").notNull().unique(),
  fixed: integer({ mode: "boolean" }).notNull().default(false),
  version: integer().notNull().default(1),
});

export const transactions = table("transactions", {
  id: integer().primaryKey({ autoIncrement: true }),
  date: text().notNull(), // YYYY-MM-DD; the first of the month with month precision
  precision: text({ enum: ["day", "month"] }).notNull(),
  amount: integer().notNull(), // minor units; negative is a refund
  categoryId: integer("category_id")
    .notNull()
    .references(() => categories.id, { onDelete: "restrict" }),
  merchant: text(),
  description: text(),
  source: text(),
  externalId: text("external_id"),
  version: integer().notNull().default(1),
});

/** Things done once in the instance's life. */
export const flags = table("flags", { name: text().primaryKey() });
