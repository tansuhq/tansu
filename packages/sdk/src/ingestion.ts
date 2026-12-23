import type { IngestBatch, IngestResult, MonthRange } from "@tansuhq/contracts";

// What every provider of an ingestion contract does with a batch, whatever
// its rows are (docs/contracts/v1.md, Ingestion contracts).

type Stored = { id: number; version: number; externalId: string | null };

export type BatchPlan<Values> = {
  /** Rows to insert, under the batch's source. */
  added: (Values & { externalId: string })[];
  /** Rows to write again, at the version after `version`. */
  changed: { id: number; version: number; values: Values }[];
  /** Ids of the rows to delete. */
  gone: number[];
  /** Every month one of these touches, ascending; none when nothing changes. */
  months: string[];
  counts: Omit<IngestResult, "rejected">;
};

/**
 * Compares a batch with the rows its source wrote before, and says what to
 * write. `rows` are the batch's good ones, as `checkRows` gives them, and
 * `valuesOf` turns one into the columns it fills. A row whose columns are
 * all as stored is left alone, so its version stays.
 */
export function planBatch<
  Row extends { externalId: string },
  Values extends Record<string, string | number | boolean | null>,
>(
  batch: {
    mode: IngestBatch<unknown>["mode"];
    scope?: MonthRange | undefined;
    rows: readonly { externalId: string }[];
  },
  rows: readonly Row[],
  stored: readonly (Stored & NoInfer<Values>)[],
  valuesOf: (row: Row) => Values,
  monthOf: (values: NoInfer<Values>) => string,
): BatchPlan<Values> {
  const { mode, scope } = batch;
  const known = new Map(stored.map((row) => [row.externalId, row]));
  const months = new Set<string>();
  const added: BatchPlan<Values>["added"] = [];
  const changed: BatchPlan<Values>["changed"] = [];
  for (const row of rows) {
    const values = valuesOf(row);
    const old = known.get(row.externalId);
    if (!old) added.push({ ...values, externalId: row.externalId });
    else if (Object.entries(values).some(([field, value]) => old[field] !== value)) {
      changed.push({ id: old.id, version: old.version, values });
      months.add(monthOf(old));
    } else continue;
    months.add(monthOf(values));
  }

  // A row the batch carries, even a rejected one, is not missing from it.
  const sent = new Set(batch.rows.map(({ externalId }) => externalId));
  const inScope = (month: string) => !scope || (month >= scope.from && month <= scope.to);
  const missing = (row: Stored & Values) => !sent.has(row.externalId as string) && inScope(monthOf(row));
  const gone = mode === "upsert" ? [] : stored.filter(missing);
  for (const row of gone) months.add(monthOf(row));

  return {
    added,
    changed,
    gone: gone.map(({ id }) => id),
    months: [...months].sort(),
    counts: {
      inserted: added.length,
      updated: changed.length,
      unchanged: rows.length - added.length - changed.length,
      deleted: gone.length,
    },
  };
}
