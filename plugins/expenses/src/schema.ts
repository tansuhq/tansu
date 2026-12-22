import { tables } from "@tansuhq/sdk";
import { integer, primaryKey, text } from "drizzle-orm/sqlite-core";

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

/** A template that writes one transaction a month. */
export const recurring = table("recurring", {
  id: integer().primaryKey({ autoIncrement: true }),
  categoryId: integer("category_id")
    .notNull()
    .references(() => categories.id, { onDelete: "restrict" }),
  merchant: text(),
  description: text(),
  amount: integer().notNull(), // minor units
  day: integer().notNull(), // 1 to 31; the month's last day when it is shorter
  firstMonth: text("first_month").notNull(),
  lastMonth: text("last_month"),
  version: integer().notNull().default(1),
});

/** The months a template has written, whatever became of the rows. */
export const recurringMonths = table(
  "recurring_months",
  {
    recurringId: integer("recurring_id")
      .notNull()
      .references(() => recurring.id, { onDelete: "cascade" }),
    month: text().notNull(),
  },
  (columns) => [primaryKey({ columns: [columns.recurringId, columns.month] })],
);
