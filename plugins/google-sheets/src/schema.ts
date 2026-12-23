import { tables } from "@tansuhq/sdk";
import type { Mapping } from "@tansuhq/sdk/tabular";
import { integer, text } from "drizzle-orm/sqlite-core";
import type { MirrorReport } from "./mirrors.ts";
import type { Report } from "./sync.ts";

// The Drizzle definitions of the tables: they mirror migrations/, which a test checks.

const t = tables("google-sheets");

export const links = t("links", {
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

export const mirrors = t("mirrors", {
  id: integer().primaryKey({ autoIncrement: true }),
  spreadsheetId: text("spreadsheet_id").notNull().unique(),
  spreadsheetTitle: text("spreadsheet_title").notNull(),
  expensesTab: integer("expenses_tab").notNull(),
  monthsTab: integer("months_tab").notNull(),
  digest: text(),
  copiedAt: text("copied_at"),
  report: text({ mode: "json" }).$type<MirrorReport>(),
});
export type Mirror = typeof mirrors.$inferSelect;

export const bridges = t("bridges", {
  id: integer().primaryKey({ autoIncrement: true }),
  spreadsheetId: text("spreadsheet_id").notNull().unique(),
  spreadsheetTitle: text("spreadsheet_title"),
  url: text(),
  secret: text(),
  nextSecret: text("next_secret"),
});
