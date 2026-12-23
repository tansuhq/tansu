import {
  type ContractImplementation,
  checkRows,
  type ExpenseRow,
  ExpenseRowSchema,
  type ExpensesIngest,
  type IngestResult,
  type ReleaseResult,
} from "@tansuhq/contracts";
import { chunks, type HostApi, nameKey, planBatch } from "@tansuhq/sdk";
import { eq, inArray } from "drizzle-orm";
import type { CategoryStore } from "./categories.ts";
import { categories, transactions } from "./schema.ts";

type Batch = Parameters<ContractImplementation<ExpensesIngest>["ingest"]>[0];
type Stored = typeof transactions.$inferSelect;
type Values = Pick<Stored, "date" | "precision" | "amount" | "categoryId" | "merchant" | "description">;

const monthOf = ({ date }: { date: string }) => date.slice(0, 7);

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
    const { source } = batch;
    const { rows, rejected } = checkRows<ExpenseRow>(batch, ExpenseRowSchema, monthOf);
    const plan = await api.transaction(async (tx) => {
      const ids = await categoryIds(tx, rows);
      const mine = await tx.select().from(transactions).where(eq(transactions.source, source));
      const plan = planBatch(
        batch,
        rows,
        mine,
        ({ externalId: _id, category, merchant = null, description = null, ...row }): Values => ({
          ...row,
          merchant,
          description,
          categoryId: ids.get(nameKey(category)) as number,
        }),
        (values) => monthOf(values),
      );
      for (const { id, version, values } of plan.changed)
        await tx
          .update(transactions)
          .set({ ...values, version: version + 1 })
          .where(eq(transactions.id, id));
      for (const chunk of chunks(plan.added.map((row) => ({ ...row, source }))))
        await tx.insert(transactions).values(chunk);
      for (const chunk of chunks(plan.gone)) await tx.delete(transactions).where(inArray(transactions.id, chunk));
      return plan;
    });

    if (plan.months.length > 0) changed(plan.months);
    return {
      ...plan.counts,
      rejected: rejected.map(({ externalId, problem }) => ({ externalId, reason: `expenses:ingest.${problem}` })),
    };
  };
}

/** `release`: a source's rows become rows entered by hand, which the user may change. */
export const releaseExpenses =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async ({ source }: { source: string }): Promise<ReleaseResult> => {
    const rows = await api.transaction((tx) =>
      tx
        .update(transactions)
        .set({ source: null, externalId: null })
        .where(eq(transactions.source, source))
        .returning({ date: transactions.date }),
    );
    if (rows.length > 0) changed([...new Set(rows.map(monthOf))].sort());
    return { released: rows.length, dropped: 0 };
  };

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
