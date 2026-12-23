import { tables } from "@tansuhq/sdk";
import { integer, real, text } from "drizzle-orm/sqlite-core";

// The Drizzle definition of each table: it mirrors migrations/, which a test
// checks. The constraints that only SQLite enforces are in the SQL.

const table = tables("debts");

export const liabilities = table("liabilities", {
  id: integer().primaryKey({ autoIncrement: true }),
  name: text().notNull(),
  nameKey: text("name_key").notNull().unique(),
  kind: text({ enum: ["mortgage", "loan", "credit", "other"] }).notNull(),
  // The terms: all set, or all null for a debt without a plan.
  principal: integer(), // minor units
  rate: real(), // nominal, a year: 0.03 is 3%
  instalments: integer(),
  firstMonth: text("first_month"), // of the first instalment
  version: integer().notNull().default(1),
});

export const balances = table("balances", {
  id: integer().primaryKey({ autoIncrement: true }),
  liabilityId: integer("liability_id")
    .notNull()
    .references(() => liabilities.id, { onDelete: "restrict" }),
  month: text().notNull(),
  balance: integer().notNull(), // minor units, owed at month end
  payment: integer(), // minor units, interest included; null when nobody said
  interest: integer(), // minor units
  /** The connector that wrote the row; null when entered by hand. */
  connector: text(),
  externalId: text("external_id"),
  version: integer().notNull().default(1),
});
