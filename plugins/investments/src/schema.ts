import { tables } from "@tansuhq/sdk";
import { integer, real, text } from "drizzle-orm/sqlite-core";

// The Drizzle definition of each table: it mirrors migrations/, which a test
// checks. The constraints that only SQLite enforces are in the SQL.

const table = tables("investments");

export const instruments = table("instruments", {
  id: integer().primaryKey({ autoIncrement: true }),
  name: text().notNull(),
  symbol: text().notNull(),
  /** A market identifier code; null when the symbol says enough. */
  exchange: text(),
  isin: text(),
  version: integer().notNull().default(1),
});

export const transactions = table("transactions", {
  id: integer().primaryKey({ autoIncrement: true }),
  instrumentId: integer("instrument_id")
    .notNull()
    .references(() => instruments.id, { onDelete: "restrict" }),
  date: text().notNull(),
  kind: text({ enum: ["buy", "sell", "dividend", "fee"] }).notNull(),
  quantity: real().notNull(),
  amount: integer().notNull(), // minor units
  fees: integer().notNull().default(0), // minor units, on top of the amount
  /** The connector that wrote the row; null when entered by hand. */
  connector: text(),
  externalId: text("external_id"),
  version: integer().notNull().default(1),
});

export const prices = table("prices", {
  id: integer().primaryKey({ autoIncrement: true }),
  instrumentId: integer("instrument_id")
    .notNull()
    .references(() => instruments.id, { onDelete: "restrict" }),
  date: text().notNull(),
  price: real().notNull(), // of one unit, in units of the base currency
  version: integer().notNull().default(1),
});
