import {
  type ContractImplementation,
  checkRows,
  type IncomeIngest,
  type IncomeRow,
  IncomeRowSchema,
  type IngestResult,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { and, eq, inArray } from "drizzle-orm";
import { nameKey } from "./names.ts";
import { entries, sources } from "./schema.ts";

/** Rows per statement: SQLite takes at most 32,766 values in one. */
const CHUNK = 500;
export function* chunks<T>(rows: readonly T[]): Generator<T[]> {
  for (let start = 0; start < rows.length; start += CHUNK) yield rows.slice(start, start + CHUNK);
}

type Batch = Parameters<ContractImplementation<IncomeIngest>["ingest"]>[0];

/**
 * `income.ingest@1`: applies a connector's batch in one transaction. `changed`
 * hears once, after the commit, of the months touched; of none, never.
 */
export const ingestIncome =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async (batch: Batch): Promise<IngestResult> => {
    const { source: connector, mode, scope } = batch;
    const { rows, rejected } = checkRows<IncomeRow>(batch, IncomeRowSchema, (row) => row.month);
    const months = new Set<string>();

    const counts = await api.transaction(async (tx) => {
      const ids = await sourceIds(tx, rows);
      const mine = await tx.select().from(entries).where(eq(entries.connector, connector));
      const stored = new Map(mine.map((row) => [row.externalId, row]));

      const added: (typeof entries.$inferInsert)[] = [];
      let updated = 0;
      for (const { externalId, source, month, amount } of rows) {
        const values = { month, amount, sourceId: ids.get(nameKey(source)) as number };
        const old = stored.get(externalId);
        if (!old) added.push({ ...values, connector, externalId });
        else if (old.month !== month || old.amount !== amount || old.sourceId !== values.sourceId) {
          await tx
            .update(entries)
            .set({ ...values, version: old.version + 1 })
            .where(eq(entries.id, old.id));
          months.add(old.month);
          updated += 1;
        } else continue;
        months.add(month);
      }
      for (const chunk of chunks(added)) await tx.insert(entries).values(chunk);

      // A row the batch carries, even a rejected one, is not missing from it.
      const sent = new Set(batch.rows.map((row) => row.externalId));
      const inScope = ({ month }: { month: string }) => !scope || (month >= scope.from && month <= scope.to);
      const gone = mode === "upsert" ? [] : mine.filter((row) => !sent.has(row.externalId as string) && inScope(row));
      for (const chunk of chunks(gone)) {
        const lost = chunk.map(({ id }) => id);
        await tx.delete(entries).where(and(eq(entries.connector, connector), inArray(entries.id, lost)));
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
      rejected: rejected.map(({ externalId, problem }) => ({ externalId, reason: `income:ingest.${problem}` })),
    };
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
