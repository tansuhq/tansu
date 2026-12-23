import { tables } from "@tansuhq/sdk";
import type { Mapping } from "@tansuhq/sdk/tabular";
import { integer, text } from "drizzle-orm/sqlite-core";
import type { Report } from "./sync.ts";

// The Drizzle definition of the table: it mirrors migrations/, which a test checks.

export const links = tables("google-sheets")("links", {
  id: integer().primaryKey({ autoIncrement: true }),
  name: text().notNull(),
  nameKey: text("name_key").notNull().unique(),
  spreadsheetId: text("spreadsheet_id").notNull(),
  spreadsheetTitle: text("spreadsheet_title").notNull(),
  tabId: integer("tab_id"),
  tabTitle: text("tab_title").notNull(),
  mapping: text({ mode: "json" }).$type<Mapping>().notNull(),
  paused: integer({ mode: "boolean" }).notNull().default(false),
  syncedAt: text("synced_at"),
  firstMonth: text("first_month"),
  lastMonth: text("last_month"),
  report: text({ mode: "json" }).$type<Report>(),
});
export type Link = typeof links.$inferSelect;
