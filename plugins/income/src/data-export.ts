import { IncomeKindSchema, type IncomeRow, IncomeRowSchema } from "@tansuhq/contracts";
import {
  type CsvValue,
  chunks,
  type ExportTable,
  type HostApi,
  type ImportResult,
  nameKey,
  type PluginExport,
} from "@tansuhq/sdk";
import { asc, eq } from "drizzle-orm";
import { sourceIds } from "./ingest.ts";
import { entries, sources } from "./schema.ts";
import { MAX_NAME } from "./sources.ts";

// The plugin's part of the instance's export, and its way back. Rows carry
// no ids: another instance has its own. A source goes by its name, an entry
// by what it says.

/** `api.exportData`: `sources` in creation order, `entries` by month. */
export const exportIncome = async ({ db }: Pick<HostApi, "db">): Promise<ExportTable[]> => [
  {
    name: "sources",
    format: "csv",
    rows: await db.select({ name: sources.name, kind: sources.kind }).from(sources).orderBy(asc(sources.id)),
  },
  {
    name: "entries",
    format: "csv",
    rows: await db
      .select({
        month: entries.month,
        source: sources.name,
        amount: entries.amount,
        connector: entries.connector,
        externalId: entries.externalId,
      })
      .from(entries)
      .innerJoin(sources, eq(sources.id, entries.sourceId))
      .orderBy(asc(entries.month), asc(entries.id)),
  },
];

type Line = Readonly<Record<string, CsvValue>>;
const rowsOf = (data: PluginExport, name: string): readonly Line[] => {
  const table = data.tables.find((each) => each.name === name);
  return table?.format === "csv" ? table.rows : [];
};

const readSource = ({ name, kind }: Line): Pick<IncomeRow, "source" | "kind"> | null => {
  const source = typeof name === "string" ? name.trim() : "";
  const known = IncomeKindSchema.safeParse(kind);
  return source !== "" && source.length <= MAX_NAME && known.success ? { source, kind: known.data } : null;
};

type Imported = IncomeRow & { connector: string | null; externalId: string | null };
const readEntry = ({ connector = null, externalId = null, ...line }: Line): Imported | null => {
  const parsed = IncomeRowSchema.safeParse(line);
  // A connector's row has both, one entered by hand neither.
  const marked = [connector, externalId].every((mark) => typeof mark === "string" && mark !== "");
  if (!parsed.success || !(marked || (connector === null && externalId === null))) return null;
  return { ...parsed.data, connector: connector as string | null, externalId: externalId as string | null };
};

type Row = Omit<typeof entries.$inferInsert, "id" | "version">;
/** What tells a row from the others: a connector's own name for it, or all that one entered by hand says. */
const keyOf = ({ connector, externalId, month, amount, sourceId }: Row) =>
  JSON.stringify(connector == null ? [month, amount, sourceId] : [connector, externalId]);

/**
 * `api.importData`: adds what this instance lacks, in one transaction, and
 * changes nothing it has. A row entered by hand is known by its content,
 * counted: two equal rows in the file and one here add one. The result
 * counts entries and the sources added.
 */
export const importIncome =
  (api: Pick<HostApi, "transaction">, changed: () => void) =>
  async (data: PluginExport): Promise<ImportResult> => {
    const lines = rowsOf(data, "entries");
    const imported = lines.map(readEntry).filter((row) => row !== null);
    const named = rowsOf(data, "sources")
      .map(readSource)
      .filter((source) => source !== null);

    const result = await api.transaction(async (tx) => {
      const before = (await tx.select({ id: sources.id }).from(sources)).length;
      const ids = await sourceIds(tx, [...named, ...imported]);

      const here = new Map<string, number>();
      for (const row of await tx.select().from(entries)) here.set(keyOf(row), (here.get(keyOf(row)) ?? 0) + 1);
      const missing: Row[] = [];
      for (const { source, month, amount, connector, externalId } of imported) {
        const row = { month, amount, connector, externalId, sourceId: ids.get(nameKey(source)) as number };
        const left = here.get(keyOf(row)) ?? 0;
        if (left > 0) {
          // A connector's row is one: a second in the file is the same.
          if (connector === null) here.set(keyOf(row), left - 1);
          continue;
        }
        if (connector !== null) here.set(keyOf(row), 1);
        missing.push(row);
      }
      for (const chunk of chunks(missing)) await tx.insert(entries).values(chunk);
      const added = missing.length + ids.size - before;
      return { inserted: added, updated: 0, skipped: lines.length - missing.length };
    });
    if (result.inserted > 0) changed();
    return result;
  };
