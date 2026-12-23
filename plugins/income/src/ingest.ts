import {
  type ContractImplementation,
  checkRows,
  type IncomeIngest,
  type IncomeRow,
  IncomeRowSchema,
  type IngestResult,
  type ReleaseResult,
} from "@tansuhq/contracts";
import { chunks, type HostApi, nameKey, planBatch } from "@tansuhq/sdk";
import { eq, inArray } from "drizzle-orm";
import { entries, sources } from "./schema.ts";

type Batch = Parameters<ContractImplementation<IncomeIngest>["ingest"]>[0];

/**
 * `income.ingest@1`: applies a connector's batch in one transaction. `changed`
 * hears once, after the commit, of the months touched; of none, never.
 */
export const ingestIncome =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async (batch: Batch): Promise<IngestResult> => {
    const { source: connector } = batch;
    const { rows, rejected } = checkRows<IncomeRow>(batch, IncomeRowSchema, (row) => row.month);
    const plan = await api.transaction(async (tx) => {
      const ids = await sourceIds(tx, rows);
      const mine = await tx.select().from(entries).where(eq(entries.connector, connector));
      const plan = planBatch(
        batch,
        rows,
        mine,
        ({ source, month, amount }) => ({ month, amount, sourceId: ids.get(nameKey(source)) as number }),
        ({ month }) => month,
      );
      for (const { id, version, values } of plan.changed)
        await tx
          .update(entries)
          .set({ ...values, version: version + 1 })
          .where(eq(entries.id, id));
      for (const chunk of chunks(plan.added.map((row) => ({ ...row, connector }))))
        await tx.insert(entries).values(chunk);
      for (const chunk of chunks(plan.gone)) await tx.delete(entries).where(inArray(entries.id, chunk));
      return plan;
    });

    if (plan.months.length > 0) changed(plan.months);
    return {
      ...plan.counts,
      rejected: rejected.map(({ externalId, problem }) => ({ externalId, reason: `income:ingest.${problem}` })),
    };
  };

/** `release`: a source's rows become rows entered by hand, which the user may change. */
export const releaseIncome =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async ({ source }: { source: string }): Promise<ReleaseResult> => {
    const rows = await api.transaction((tx) =>
      tx
        .update(entries)
        .set({ connector: null, externalId: null })
        .where(eq(entries.connector, source))
        .returning({ month: entries.month }),
    );
    if (rows.length > 0) changed([...new Set(rows.map((row) => row.month))].sort());
    return { released: rows.length, dropped: 0 };
  };

/**
 * The id of each row's source by its folded name; a name nobody has yet
 * becomes a source, of the row's kind. One that exists keeps its own.
 */
export async function sourceIds(
  tx: HostApi["db"],
  rows: readonly Pick<IncomeRow, "source" | "kind">[],
): Promise<Map<string, number>> {
  const known = await tx.select({ id: sources.id, nameKey: sources.nameKey }).from(sources);
  const ids = new Map(known.map((source) => [source.nameKey, source.id]));
  for (const { source, kind = "other" } of rows) {
    const key = nameKey(source);
    if (ids.has(key)) continue;
    const [created] = await tx
      .insert(sources)
      .values({ name: source, nameKey: key, kind })
      .returning({ id: sources.id });
    ids.set(key, (created as { id: number }).id);
  }
  return ids;
}
