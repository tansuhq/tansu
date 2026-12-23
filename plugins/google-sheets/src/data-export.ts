import { MonthSchema } from "@tansuhq/contracts";
import { type ExportTable, type HostApi, type ImportResult, nameKey, type PluginExport } from "@tansuhq/sdk";
import { MappingSchema } from "@tansuhq/sdk/tabular";
import { asc } from "drizzle-orm";
import { spreadsheetId } from "./client.ts";
import { MAX_NAME } from "./links.ts";
import { links } from "./schema.ts";

// The plugin's part of the instance's export, and its way back: which tabs
// are connected and how they are read. The key for Google is a setting, and
// no setting is in an export. Neither is the last report, which quotes cells,
// nor the copies: two instances would write over each other's tabs. Nor are
// the scripts in the sheets, which go with a secret.

/** `api.exportData`: `links`, in the order they were connected. */
export const exportLinks = async ({ db }: Pick<HostApi, "db">): Promise<ExportTable[]> => {
  const rows = await db.select().from(links).orderBy(asc(links.id));
  return [
    {
      name: "links",
      format: "json",
      data: rows.map(({ id: _id, nameKey: _key, report: _report, syncedAt: _at, ...link }) => link),
    },
  ];
};

type Row = typeof links.$inferInsert;
const MAX_TITLE = 1000;
const isTitle = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_TITLE;

function readLink(value: unknown): Row | null {
  const link = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const { spreadsheetTitle, tabTitle, tabId, paused, firstMonth, lastMonth } = link;
  const name = typeof link.name === "string" ? link.name.trim() : "";
  const spreadsheet = typeof link.spreadsheetId === "string" ? spreadsheetId(link.spreadsheetId) : null;
  const mapping = MappingSchema.safeParse(link.mapping);
  if (name === "" || name.length > MAX_NAME || !spreadsheet || !mapping.success) return null;
  if (!isTitle(spreadsheetTitle) || !isTitle(tabTitle) || typeof paused !== "boolean") return null;
  if (tabId !== null && !(Number.isSafeInteger(tabId) && (tabId as number) >= 0)) return null;
  // The months already written: without them the next sync could not tell what is gone.
  const [from, to] = [firstMonth, lastMonth].map((month) => MonthSchema.safeParse(month).data ?? null);
  return {
    name,
    nameKey: nameKey(name),
    spreadsheetId: spreadsheet,
    spreadsheetTitle,
    tabId: tabId as number | null,
    tabTitle,
    mapping: mapping.data,
    paused,
    firstMonth: from && to ? from : null,
    lastMonth: from && to ? to : null,
  };
}

/** `api.importData`: connects the tabs this instance lacks, by name, and changes none it has. */
export const importLinks =
  (api: Pick<HostApi, "transaction">) =>
  async ({ tables }: PluginExport): Promise<ImportResult> => {
    const table = tables.find(({ name }) => name === "links");
    const values = table?.format === "json" && Array.isArray(table.data) ? (table.data as unknown[]) : [];
    const rows = values.map(readLink).filter((row) => row !== null);
    const inserted = await api.transaction(async (tx) => {
      let added = 0;
      for (const row of rows)
        added += (await tx.insert(links).values(row).onConflictDoNothing().returning({ id: links.id })).length;
      return added;
    });
    return { inserted, updated: 0, skipped: values.length - inserted };
  };
