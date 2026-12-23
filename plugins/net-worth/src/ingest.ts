import {
  type AssetBalanceRow,
  AssetBalanceRowSchema,
  type AssetBalancesIngest,
  type ContractImplementation,
  checkRows,
  type IngestResult,
  isLiquidClass,
  type ReleaseResult,
} from "@tansuhq/contracts";
import { chunks, type HostApi, nameKey, planBatch } from "@tansuhq/sdk";
import { desc, eq, inArray, isNull } from "drizzle-orm";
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
    const { source: connector } = batch;
    const { rows, rejected } = checkRows<AssetBalanceRow>(batch, AssetBalanceRowSchema, (row) => row.month);
    const plan = await api.transaction(async (tx) => {
      const ids = await accountIds(tx, rows);
      const mine = await tx.select().from(balances).where(eq(balances.connector, connector));
      const plan = planBatch(
        batch,
        rows,
        mine,
        ({ account, month, balance, costBasis = null }) => ({
          month,
          balance,
          costBasis,
          accountId: ids.get(nameKey(account)) as number,
        }),
        ({ month }) => month,
      );
      for (const { id, version, values } of plan.changed)
        await tx
          .update(balances)
          .set({ ...values, version: version + 1 })
          .where(eq(balances.id, id));
      for (const chunk of chunks(plan.added.map((row) => ({ ...row, connector }))))
        await tx.insert(balances).values(chunk);
      for (const chunk of chunks(plan.gone)) await tx.delete(balances).where(inArray(balances.id, chunk));
      return plan;
    });

    if (plan.months.length > 0) changed(plan.months);
    return {
      ...plan.counts,
      rejected: rejected.map(({ externalId, problem }) => ({ externalId, reason: `net-worth:ingest.${problem}` })),
    };
  };

/**
 * `release`: a source's balances become balances entered by hand, which the
 * user may change. A account has one of those a month: one already there
 * stays, and of two released the later, which is the one that counted.
 */
export const releaseBalances =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async ({ source }: { source: string }): Promise<ReleaseResult> => {
    const { months, ...result } = await api.transaction(async (tx) => {
      const mine = await tx.select().from(balances).where(eq(balances.connector, source)).orderBy(desc(balances.id));
      const placeOf = (row: { accountId: number; month: string }) => `${row.accountId} ${row.month}`;
      const byHand = await tx.select().from(balances).where(isNull(balances.connector));
      const taken = new Set(byHand.map(placeOf));
      const [kept, gone]: [number[], number[]] = [[], []];
      for (const row of mine) {
        (taken.has(placeOf(row)) ? gone : kept).push(row.id);
        taken.add(placeOf(row));
      }
      for (const chunk of chunks(gone)) await tx.delete(balances).where(inArray(balances.id, chunk));
      for (const chunk of chunks(kept))
        await tx.update(balances).set({ connector: null, externalId: null }).where(inArray(balances.id, chunk));
      return { released: kept.length, dropped: gone.length, months: mine.map(({ month }) => month) };
    });
    if (months.length > 0) changed([...new Set(months)].sort());
    return result;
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
