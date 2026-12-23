import { type DebtScheduleRow, DebtScheduleRowSchema, LiabilityKindSchema } from "@tansuhq/contracts";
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
import { liabilityIds, type NamedLiability } from "./ingest.ts";
import { MAX_NAME } from "./liabilities.ts";
import { balances, liabilities } from "./schema.ts";
import { readTerms } from "./terms.ts";

// The plugin's part of the instance's export, and its way back. Rows carry
// no ids: another instance has its own. A debt goes by its name.

/** `api.exportData`: `liabilities` in creation order, `balances` by month. */
export const exportDebts = async ({ db }: Pick<HostApi, "db">): Promise<ExportTable[]> => [
  {
    name: "liabilities",
    format: "csv",
    rows: await db
      .select({
        name: liabilities.name,
        kind: liabilities.kind,
        principal: liabilities.principal,
        rate: liabilities.rate,
        instalments: liabilities.instalments,
        firstMonth: liabilities.firstMonth,
      })
      .from(liabilities)
      .orderBy(asc(liabilities.id)),
  },
  {
    name: "balances",
    format: "csv",
    rows: await db
      .select({
        month: balances.month,
        liability: liabilities.name,
        balance: balances.balance,
        payment: balances.payment,
        interest: balances.interest,
        connector: balances.connector,
        externalId: balances.externalId,
      })
      .from(balances)
      .innerJoin(liabilities, eq(liabilities.id, balances.liabilityId))
      .orderBy(asc(balances.month), asc(balances.id)),
  },
];

type Line = Readonly<Record<string, CsvValue>>;
const rowsOf = (data: PluginExport, name: string): readonly Line[] => {
  const table = data.tables.find((each) => each.name === name);
  return table?.format === "csv" ? table.rows : [];
};

const readLiability = ({ name, kind, ...line }: Line): NamedLiability | null => {
  const liability = typeof name === "string" ? name.trim() : "";
  const known = LiabilityKindSchema.safeParse(kind);
  const terms = readTerms(line);
  if (liability === "" || liability.length > MAX_NAME || !known.success || (terms && "wrong" in terms)) return null;
  return { liability, kind: known.data, terms };
};

type Imported = DebtScheduleRow & { connector: string | null; externalId: string | null };
const readBalance = ({ connector = null, externalId = null, ...line }: Line): Imported | null => {
  // A debt the file does not describe is of the kind that says nothing.
  const row = Object.fromEntries(Object.entries(line).filter(([, value]) => value !== null));
  const parsed = DebtScheduleRowSchema.safeParse({ ...row, kind: "other" });
  // A connector's row has both, one entered by hand neither.
  const marked = [connector, externalId].every((mark) => typeof mark === "string" && mark !== "");
  if (!parsed.success || !(marked || (connector === null && externalId === null))) return null;
  return { ...parsed.data, connector: connector as string | null, externalId: externalId as string | null };
};

type Row = Omit<typeof balances.$inferInsert, "id" | "version">;
/** What tells a row from the others: a connector's own name for it, or the debt and month of one entered by hand. */
const keyOf = ({ connector, externalId, month, liabilityId }: Row) =>
  JSON.stringify(connector == null ? [liabilityId, month] : [connector, externalId]);

/**
 * `api.importData`: adds what this instance lacks, in one transaction, and
 * changes nothing it has: a debt that exists keeps its terms, and the
 * balance it has by hand for a month. The result counts balances and the
 * debts added.
 */
export const importDebts =
  (api: Pick<HostApi, "transaction">, changed: () => void) =>
  async (data: PluginExport): Promise<ImportResult> => {
    const lines = rowsOf(data, "balances");
    const imported = lines.map(readBalance).filter((row) => row !== null);
    const named = rowsOf(data, "liabilities")
      .map(readLiability)
      .filter((liability) => liability !== null);

    const result = await api.transaction(async (tx) => {
      const before = (await tx.select({ id: liabilities.id }).from(liabilities)).length;
      const ids = await liabilityIds(tx, [...named, ...imported]);

      const here = new Set((await tx.select().from(balances)).map(keyOf));
      const missing: Row[] = [];
      for (const { liability, kind: _kind, ...values } of imported) {
        const row = { ...values, liabilityId: ids.get(nameKey(liability)) as number };
        if (here.has(keyOf(row))) continue;
        here.add(keyOf(row));
        missing.push(row);
      }
      for (const chunk of chunks(missing)) await tx.insert(balances).values(chunk);
      const added = missing.length + ids.size - before;
      return { inserted: added, updated: 0, skipped: lines.length - missing.length };
    });
    if (result.inserted > 0) changed();
    return result;
  };
