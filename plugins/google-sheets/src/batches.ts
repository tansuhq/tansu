import { addMonths, MAX_INGEST_ROWS, type Month, type MonthRange } from "@tansuhq/contracts";
import type { MappedRow, MappedTable } from "@tansuhq/sdk/tabular";

// A tab's rows as the batches that make its plugin hold the same, and no more.

export type Batch = {
  mode: "snapshot" | "upsert";
  scope?: MonthRange;
  rows: (MappedRow["values"] & { externalId: string })[];
};

/** The longest range a contract takes. */
const MAX_MONTHS = 600;

export const monthOf = ({ values }: MappedRow): Month =>
  typeof values.month === "string" ? values.month : String(values.date).slice(0, 7);

export function spanOf(months: readonly Month[]): MonthRange | null {
  const sorted = [...months].sort();
  const [from, to] = [sorted[0], sorted.at(-1)];
  return from && to ? { from, to } : null;
}

const asRow = ({ externalId, values }: MappedRow) => ({ ...values, externalId });

/**
 * One snapshot when it fits. A sheet too long for one goes month by month,
 * over the months written before (`written`) and now, so that a row gone from
 * the sheet goes from the plugin wherever it was. A month with a cell nobody
 * can read only gains rows until the cell is put right: a typo in the sheet
 * never removes data. Null when one month alone is too long for a batch.
 */
export function batchesOf(
  { rows, problems }: Pick<MappedTable, "rows" | "problems">,
  written: MonthRange | null,
): Batch[] | null {
  const held = new Set(problems.flatMap(({ month }) => month ?? []));
  if (held.size === 0 && rows.length <= MAX_INGEST_ROWS) return [{ mode: "snapshot", rows: rows.map(asRow) }];

  const byMonth = Map.groupBy(rows, monthOf);
  const span = spanOf([...byMonth.keys(), ...(written ? [written.from, written.to] : [])]);
  if (!span) return [];
  const batches: Batch[] = [];
  let open: { from: Month; to: Month; months: number; rows: Batch["rows"] } | null = null;
  const close = () => {
    if (open) batches.push({ mode: "snapshot", scope: { from: open.from, to: open.to }, rows: open.rows });
    open = null;
  };
  for (let month = span.from; month <= span.to; month = addMonths(month, 1)) {
    const mine = (byMonth.get(month) ?? []).map(asRow);
    if (mine.length > MAX_INGEST_ROWS) return null;
    if (held.has(month)) {
      close();
      if (mine.length > 0) batches.push({ mode: "upsert", rows: mine });
      continue;
    }
    if (open && (open.months === MAX_MONTHS || open.rows.length + mine.length > MAX_INGEST_ROWS)) close();
    open ??= { from: month, to: month, months: 0, rows: [] };
    open.to = month;
    open.months++;
    open.rows.push(...mine);
  }
  close();
  return batches;
}

/** Rows of the sheet its plugin does not have, after a sync that wrote. */
export const behind = ({ left, rejected }: { left?: { count: number }; rejected?: { count: number } }) =>
  (left?.count ?? 0) + (rejected?.count ?? 0);
