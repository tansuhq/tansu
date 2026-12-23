import { type ExportTable, type HostApi, type ImportResult, nameKey, type PluginExport } from "@tansuhq/sdk";
import { MappingSchema } from "@tansuhq/sdk/tabular";
import { asc } from "drizzle-orm";
import { sources } from "./schema.ts";
import { MAX_FILE_NAME, MAX_NAME } from "./sources.ts";

// The plugin's part of the instance's export, and its way back: which files
// were imported and how they were read, so that the next one is recognised.
// The rows themselves are in the export of the plugins that keep them.

/** `api.exportData`: `imports`, in the order they were made. */
export const exportImports = async ({ db }: Pick<HostApi, "db">): Promise<ExportTable[]> => {
  const rows = await db.select().from(sources).orderBy(asc(sources.id));
  return [{ name: "imports", format: "json", data: rows.map(({ id: _id, nameKey: _key, ...source }) => source) }];
};

type Row = typeof sources.$inferInsert;
function readSource(value: unknown): Row | null {
  const source = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const { fileName, importedAt, rowCount } = source;
  const name = typeof source.name === "string" ? source.name.trim() : "";
  const mapping = MappingSchema.safeParse(source.mapping);
  if (name === "" || name.length > MAX_NAME || !mapping.success) return null;
  if (typeof fileName !== "string" || fileName.length > MAX_FILE_NAME) return null;
  if (typeof importedAt !== "string" || Number.isNaN(Date.parse(importedAt))) return null;
  if (!Number.isSafeInteger(rowCount) || (rowCount as number) < 0) return null;
  return {
    name,
    nameKey: nameKey(name),
    mapping: mapping.data,
    fileName,
    importedAt: new Date(importedAt).toISOString(),
    rowCount: rowCount as number,
  };
}

/** `api.importData`: adds the imports this instance lacks, by name, and changes none it has. */
export const importImports =
  (api: Pick<HostApi, "transaction">) =>
  async ({ tables }: PluginExport): Promise<ImportResult> => {
    const table = tables.find(({ name }) => name === "imports");
    const values = table?.format === "json" && Array.isArray(table.data) ? (table.data as unknown[]) : [];
    const rows = values.map(readSource).filter((row) => row !== null);
    const inserted = await api.transaction(async (tx) => {
      let added = 0;
      for (const row of rows)
        added += (await tx.insert(sources).values(row).onConflictDoNothing().returning({ id: sources.id })).length;
      return added;
    });
    return { inserted, updated: 0, skipped: values.length - inserted };
  };
