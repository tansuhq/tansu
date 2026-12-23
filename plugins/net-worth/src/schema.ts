import { tables } from "@tansuhq/sdk";
import { integer, text } from "drizzle-orm/sqlite-core";

// The Drizzle definition of each table: it mirrors migrations/, which a test
// checks. The constraints that only SQLite enforces are in the SQL.

const table = tables("net-worth");

export const accounts = table("accounts", {
  id: integer().primaryKey({ autoIncrement: true }),
  name: text().notNull(),
  nameKey: text("name_key").notNull().unique(),
  class: text({ enum: ["cash", "investments", "pension", "property", "vehicle", "other"] }).notNull(),
  liquid: integer({ mode: "boolean" }).notNull(),
  version: integer().notNull().default(1),
  /** The month another plugin starts reporting the account, which from then on is worth zero here. */
  elsewhereFrom: text("elsewhere_from"),
});

export const balances = table("balances", {
  id: integer().primaryKey({ autoIncrement: true }),
  accountId: integer("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "restrict" }),
  month: text().notNull(),
  balance: integer().notNull(), // minor units, at month end
  costBasis: integer("cost_basis"), // minor units; null when nobody said
  /** The connector that wrote the row; null when entered by hand. */
  connector: text(),
  externalId: text("external_id"),
  version: integer().notNull().default(1),
});
