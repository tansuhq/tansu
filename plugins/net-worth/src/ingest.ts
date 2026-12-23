import {
  type AssetBalanceRow,
  AssetBalanceRowSchema,
  type AssetBalancesIngest,
  type ContractImplementation,
  checkRows,
  type IngestResult,
  isLiquidClass,
} from "@tansuhq/contracts";
import { chunks, type HostApi, nameKey } from "@tansuhq/sdk";
import { and, eq, inArray } from "drizzle-orm";
import { accounts, balances } from "./schema.ts";

type Batch = Parameters<ContractImplementation<AssetBalancesIngest>["ingest"]>[0];

/**
 * `asset-balances.ingest@1`: applies a connector's batch in one transaction.
 * `changed` hears once, after the commit, of the months touched; of none,
 * never.
 */
export const ingestBalances =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async (batch: Batch): Promise<IngestResult> => {
    const { source: connector, mode, scope } = batch;
    const { rows, rejected } = checkRows<AssetBalanceRow>(batch, AssetBalanceRowSchema, (row) => row.month);
    const months = new Set<string>();

    const counts = await api.transaction(async (tx) => {
      const ids = await accountIds(tx, rows);
      const mine = await tx.select().from(balances).where(eq(balances.connector, connector));
      const stored = new Map(mine.map((row) => [row.externalId, row]));

      const added: (typeof balances.$inferInsert)[] = [];
      let updated = 0;
      for (const { externalId, account, month, balance, costBasis = null } of rows) {
        const values = { month, balance, costBasis, accountId: ids.get(nameKey(account)) as number };
        const old = stored.get(externalId);
        if (!old) added.push({ ...values, connector, externalId });
        else if (
          old.month !== month ||
          old.balance !== balance ||
          old.costBasis !== costBasis ||
          old.accountId !== values.accountId
        ) {
          await tx
            .update(balances)
            .set({ ...values, version: old.version + 1 })
            .where(eq(balances.id, old.id));
          months.add(old.month);
          updated += 1;
        } else continue;
        months.add(month);
      }
      for (const chunk of chunks(added)) await tx.insert(balances).values(chunk);

      // A row the batch carries, even a rejected one, is not missing from it.
      const sent = new Set(batch.rows.map((row) => row.externalId));
      const inScope = ({ month }: { month: string }) => !scope || (month >= scope.from && month <= scope.to);
      const gone = mode === "upsert" ? [] : mine.filter((row) => !sent.has(row.externalId as string) && inScope(row));
      for (const chunk of chunks(gone)) {
        const lost = chunk.map(({ id }) => id);
        await tx.delete(balances).where(and(eq(balances.connector, connector), inArray(balances.id, lost)));
      }
      for (const { month } of gone) months.add(month);

      return {
        inserted: added.length,
        updated,
        unchanged: rows.length - added.length - updated,
        deleted: gone.length,
      };
    });

    if (months.size > 0) changed([...months].sort());
    return {
      ...counts,
      rejected: rejected.map(({ externalId, problem }) => ({ externalId, reason: `net-worth:ingest.${problem}` })),
    };
  };

/** An account as a row that may create it describes it. */
export type NamedAccount = Pick<AssetBalanceRow, "account" | "class" | "liquid"> & { elsewhereFrom?: string | null };

/**
 * The id of each row's account by its folded name; a name nobody has yet
 * becomes an account as the row describes it. One that exists stays as it is.
 */
export async function accountIds(tx: HostApi["db"], rows: readonly NamedAccount[]): Promise<Map<string, number>> {
  const known = await tx.select({ id: accounts.id, nameKey: accounts.nameKey }).from(accounts);
  const ids = new Map(known.map((account) => [account.nameKey, account.id]));
  for (const { account, class: assetClass, liquid = isLiquidClass(assetClass), elsewhereFrom = null } of rows) {
    const key = nameKey(account);
    if (ids.has(key)) continue;
    const [created] = await tx
      .insert(accounts)
      .values({ name: account, nameKey: key, class: assetClass, liquid, elsewhereFrom })
      .returning({ id: accounts.id });
    ids.set(key, (created as { id: number }).id);
  }
  return ids;
}
