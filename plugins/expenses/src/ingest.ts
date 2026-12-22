import {
  type ContractImplementation,
  checkRows,
  type ExpenseRow,
  ExpenseRowSchema,
  type ExpensesIngest,
  type IngestResult,
} from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { and, eq, inArray } from "drizzle-orm";
import type { CategoryStore } from "./categories.ts";
import { nameKey } from "./names.ts";
import { categories, transactions } from "./schema.ts";

/** Rows per statement: SQLite takes at most 32,766 values in one. */
const CHUNK = 500;
export function* chunks<T>(rows: readonly T[]): Generator<T[]> {
  for (let start = 0; start < rows.length; start += CHUNK) yield rows.slice(start, start + CHUNK);
}

type Batch = Parameters<ContractImplementation<ExpensesIngest>["ingest"]>[0];
type Stored = typeof transactions.$inferSelect;
type Values = Pick<Stored, "date" | "precision" | "amount" | "categoryId" | "merchant" | "description">;

const monthOf = ({ date }: { date: string }) => date.slice(0, 7);
const differs = (stored: Stored, values: Values) =>
  (Object.keys(values) as (keyof Values)[]).some((field) => stored[field] !== values[field]);

/**
 * `expenses.ingest@1`: applies a connector's batch in one transaction. `changed`
 * hears once, after the commit, of the months touched; of none, never.
 */
export function ingestExpenses(
  api: Pick<HostApi, "transaction">,
  { ready }: CategoryStore,
  changed: (months: string[]) => void,
) {
  return async (batch: Batch): Promise<IngestResult> => {
    // The starter set first, so that a batch's names meet it.
    await ready();
    const { source, mode, scope } = batch;
    const { rows, rejected } = checkRows<ExpenseRow>(batch, ExpenseRowSchema, monthOf);
    const months = new Set<string>();

    const counts = await api.transaction(async (tx) => {
      const ids = await categoryIds(tx, rows);
      const mine = await tx.select().from(transactions).where(eq(transactions.source, source));
      const stored = new Map(mine.map((row) => [row.externalId, row]));

      const added: (typeof transactions.$inferInsert)[] = [];
      let updated = 0;
      for (const { externalId, category, merchant, description, ...row } of rows) {
        const values: Values = {
          ...row,
          categoryId: ids.get(nameKey(category)) as number,
          merchant: merchant ?? null,
          description: description ?? null,
        };
        const old = stored.get(externalId);
        if (!old) added.push({ ...values, source, externalId });
        else if (differs(old, values)) {
          await tx
            .update(transactions)
            .set({ ...values, version: old.version + 1 })
            .where(eq(transactions.id, old.id));
          months.add(monthOf(old));
          updated += 1;
        } else continue;
        months.add(monthOf(values));
      }
      for (const chunk of chunks(added)) await tx.insert(transactions).values(chunk);

      // A row the batch carries, even a rejected one, is not missing from it.
      const sent = new Set(batch.rows.map((row) => row.externalId));
      const gone =
        mode === "upsert"
          ? []
          : mine.filter(
              (row) =>
                !sent.has(row.externalId as string) &&
                (!scope || (monthOf(row) >= scope.from && monthOf(row) <= scope.to)),
            );
      for (const chunk of chunks(gone))
        await tx.delete(transactions).where(
          and(
            eq(transactions.source, source),
            inArray(
              transactions.id,
              chunk.map((row) => row.id),
            ),
          ),
        );
      for (const row of gone) months.add(monthOf(row));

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
      rejected: rejected.map(({ externalId, problem }) => ({ externalId, reason: `expenses:ingest.${problem}` })),
    };
  };
}

/** The id of each row's category by its folded name; a name nobody has yet becomes a category. */
export async function categoryIds(
  tx: HostApi["db"],
  rows: readonly Pick<ExpenseRow, "category">[],
): Promise<Map<string, number>> {
  const known = await tx.select({ id: categories.id, nameKey: categories.nameKey }).from(categories);
  const ids = new Map(known.map((category) => [category.nameKey, category.id]));
  for (const { category } of rows) {
    const key = nameKey(category);
    if (ids.has(key)) continue;
    const [created] = await tx
      .insert(categories)
      .values({ name: category, nameKey: key })
      .returning({ id: categories.id });
    ids.set(key, (created as { id: number }).id);
  }
  return ids;
}
