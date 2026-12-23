import { tables } from "@tansuhq/sdk";
import { integer, primaryKey, real, text } from "drizzle-orm/sqlite-core";

// The Drizzle definition of each table: it mirrors migrations/, which a test
// checks. The constraints that only SQLite enforces are in the SQL.

const table = tables("yahoo-prices");

export const instruments = table("instruments", {
  id: integer().primaryKey({ autoIncrement: true }),
  symbol: text().notNull(),
  exchange: text(),
  yahooSymbol: text("yahoo_symbol").notNull(),
  currency: text(),
  askedOn: text("asked_on").notNull(),
  triedAt: text("tried_at"),
  asOf: text("as_of"),
  problem: text({ enum: ["unknown", "failed"] }),
});

export const closes = table(
  "closes",
  {
    instrumentId: integer("instrument_id")
      .notNull()
      .references(() => instruments.id, { onDelete: "cascade" }),
    date: text().notNull(),
    close: real().notNull(),
  },
  ({ instrumentId, date }) => [primaryKey({ columns: [instrumentId, date] })],
);
