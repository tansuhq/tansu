import { tables } from "@tansuhq/sdk";
import { integer, text } from "drizzle-orm/sqlite-core";

// The Drizzle definition of each table: it mirrors migrations/, which a test
// checks. The constraints that only SQLite enforces are in the SQL.

const table = tables("income");

export const sources = table("sources", {
  id: integer().primaryKey({ autoIncrement: true }),
  name: text().notNull(),
  nameKey: text("name_key").notNull().unique(),
  kind: text({ enum: ["work", "pension", "property", "investment", "other"] }).notNull(),
  version: integer().notNull().default(1),
});

export const entries = table("entries", {
  id: integer().primaryKey({ autoIncrement: true }),
  month: text().notNull(),
  sourceId: integer("source_id")
    .notNull()
    .references(() => sources.id, { onDelete: "restrict" }),
  amount: integer().notNull(), // minor units, net of tax; negative is a correction
  /** What the contract calls a batch's `source`: here a source is who pays. */
  connector: text(),
  externalId: text("external_id"),
  version: integer().notNull().default(1),
});
