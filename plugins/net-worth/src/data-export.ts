import { type AssetBalanceRow, AssetBalanceRowSchema, AssetClassSchema } from "@tansuhq/contracts";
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
import { MAX_NAME } from "./accounts.ts";
import { isMonth } from "./balances.ts";
import { accountIds, type NamedAccount } from "./ingest.ts";
import { accounts, balances } from "./schema.ts";

// The plugin's part of the instance's export, and its way back. Rows carry
// no ids: another instance has its own. An account goes by its name.

/** `api.exportData`: `accounts` in creation order, `balances` by month. */
export const exportNetWorth = async ({ db }: Pick<HostApi, "db">): Promise<ExportTable[]> => [
  {
    name: "accounts",
    format: "csv",
    rows: await db
      .select({
        name: accounts.name,
        class: accounts.class,
        liquid: accounts.liquid,
        elsewhereFrom: accounts.elsewhereFrom,
      })
      .from(accounts)
      .orderBy(asc(accounts.id)),
  },
  {
    name: "balances",
    format: "csv",
    rows: await db
      .select({
        month: balances.month,
        account: accounts.name,
        balance: balances.balance,
        costBasis: balances.costBasis,
        connector: balances.connector,
        externalId: balances.externalId,
      })
      .from(balances)
      .innerJoin(accounts, eq(accounts.id, balances.accountId))
      .orderBy(asc(balances.month), asc(balances.id)),
  },
];

type Line = Readonly<Record<string, CsvValue>>;
const rowsOf = (data: PluginExport, name: string): readonly Line[] => {
  const table = data.tables.find((each) => each.name === name);
  return table?.format === "csv" ? table.rows : [];
};

const readAccount = ({ name, class: assetClass, liquid, elsewhereFrom = null }: Line): NamedAccount | null => {
  const account = typeof name === "string" ? name.trim() : "";
  const known = AssetClassSchema.safeParse(assetClass);
  if (account === "" || account.length > MAX_NAME || !known.success) return null;
  if (typeof liquid !== "boolean" || !(elsewhereFrom === null || isMonth(elsewhereFrom))) return null;
  return { account, class: known.data, liquid, elsewhereFrom };
};

type Imported = Omit<AssetBalanceRow, "liquid"> & { connector: string | null; externalId: string | null };
const readBalance = ({ connector = null, externalId = null, costBasis = null, ...line }: Line): Imported | null => {
  // An account the file does not describe is of the class that says nothing.
  const row = { ...line, class: "other", ...(costBasis === null ? {} : { costBasis }) };
  const parsed = AssetBalanceRowSchema.safeParse(row);
  // A connector's row has both, one entered by hand neither.
  const marked = [connector, externalId].every((mark) => typeof mark === "string" && mark !== "");
  if (!parsed.success || !(marked || (connector === null && externalId === null))) return null;
  return { ...parsed.data, connector: connector as string | null, externalId: externalId as string | null };
};

type Row = Omit<typeof balances.$inferInsert, "id" | "version">;
/** What tells a row from the others: a connector's own name for it, or the account and month of one entered by hand. */
const keyOf = ({ connector, externalId, month, accountId }: Row) =>
  JSON.stringify(connector == null ? [accountId, month] : [connector, externalId]);

/**
 * `api.importData`: adds what this instance lacks, in one transaction, and
 * changes nothing it has: an account that exists stays as it is, and so does
 * the balance it has by hand for a month. The result counts balances and the
 * accounts added.
 */
export const importNetWorth =
  (api: Pick<HostApi, "transaction">, changed: () => void) =>
  async (data: PluginExport): Promise<ImportResult> => {
    const lines = rowsOf(data, "balances");
    const imported = lines.map(readBalance).filter((row) => row !== null);
    const named = rowsOf(data, "accounts")
      .map(readAccount)
      .filter((account) => account !== null);

    const result = await api.transaction(async (tx) => {
      const before = (await tx.select({ id: accounts.id }).from(accounts)).length;
      const ids = await accountIds(tx, [...named, ...imported]);

      const here = new Set((await tx.select().from(balances)).map(keyOf));
      const missing: Row[] = [];
      for (const { account, month, balance, costBasis = null, connector, externalId } of imported) {
        const accountId = ids.get(nameKey(account)) as number;
        const row = { accountId, month, balance, costBasis, connector, externalId };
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
