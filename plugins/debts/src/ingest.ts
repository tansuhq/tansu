import {
  type ContractImplementation,
  checkRows,
  type DebtScheduleRow,
  DebtScheduleRowSchema,
  type DebtsIngest,
  type IngestResult,
  type ReleaseResult,
} from "@tansuhq/contracts";
import { chunks, type HostApi, nameKey, planBatch } from "@tansuhq/sdk";
import { desc, eq, inArray, isNull } from "drizzle-orm";
import { balances, liabilities } from "./schema.ts";
import type { Terms } from "./terms.ts";

type Batch = Parameters<ContractImplementation<DebtsIngest>["ingest"]>[0];

/**
 * `debts.ingest@1`: applies a connector's batch in one transaction. `changed`
 * hears once, after the commit, of the months touched; of none, never.
 */
export const ingestSchedules =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async (batch: Batch): Promise<IngestResult> => {
    const { source: connector } = batch;
    const { rows, rejected } = checkRows<DebtScheduleRow>(batch, DebtScheduleRowSchema, (row) => row.month);
    const plan = await api.transaction(async (tx) => {
      const ids = await liabilityIds(tx, rows);
      const mine = await tx.select().from(balances).where(eq(balances.connector, connector));
      const plan = planBatch(
        batch,
        rows,
        mine,
        ({ liability, month, balance, payment = null, interest = null }) => ({
          month,
          balance,
          payment,
          interest,
          liabilityId: ids.get(nameKey(liability)) as number,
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
      rejected: rejected.map(({ externalId, problem }) => ({ externalId, reason: `debts:ingest.${problem}` })),
    };
  };

/**
 * `release`: a source's balances become balances entered by hand, which the
 * user may change. A debt has one of those a month: one already there
 * stays, and of two released the later, which is the one that counted.
 */
export const releaseSchedules =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async ({ source }: { source: string }): Promise<ReleaseResult> => {
    const { months, ...result } = await api.transaction(async (tx) => {
      const mine = await tx.select().from(balances).where(eq(balances.connector, source)).orderBy(desc(balances.id));
      const placeOf = (row: { liabilityId: number; month: string }) => `${row.liabilityId} ${row.month}`;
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

/** A debt as a row that may create it describes it. */
export type NamedLiability = Pick<DebtScheduleRow, "liability" | "kind"> & { terms?: Terms | null };

/**
 * The id of each row's debt by its folded name; a name nobody has yet
 * becomes a debt as the row describes it. One that exists stays as it is.
 */
export async function liabilityIds(tx: HostApi["db"], rows: readonly NamedLiability[]): Promise<Map<string, number>> {
  const known = await tx.select({ id: liabilities.id, nameKey: liabilities.nameKey }).from(liabilities);
  const ids = new Map(known.map((liability) => [liability.nameKey, liability.id]));
  for (const { liability, kind, terms } of rows) {
    const key = nameKey(liability);
    if (ids.has(key)) continue;
    const [created] = await tx
      .insert(liabilities)
      .values({ name: liability, nameKey: key, kind, ...terms })
      .returning({ id: liabilities.id });
    ids.set(key, (created as { id: number }).id);
  }
  return ids;
}
