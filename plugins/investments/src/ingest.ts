import {
  type ContractImplementation,
  checkRows,
  type IngestResult,
  type InstrumentRef,
  type InvestmentRow,
  InvestmentRowSchema,
  type InvestmentsIngest,
  type ReleaseResult,
} from "@tansuhq/contracts";
import { chunks, type HostApi, planBatch } from "@tansuhq/sdk";
import { eq, inArray } from "drizzle-orm";
import { monthOf } from "./filter.ts";
import { instruments, transactions } from "./schema.ts";

type Batch = Parameters<ContractImplementation<InvestmentsIngest>["ingest"]>[0];

/**
 * `investments.ingest@1`: applies a connector's batch in one transaction.
 * `changed` hears once, after the commit, of the months touched; of none,
 * never. A sale of more than is held is stored as it came: the holding says
 * so (src/holdings.ts), and a later batch may bring the purchase.
 */
export const ingestTransactions =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async (batch: Batch): Promise<IngestResult> => {
    const { source: connector } = batch;
    const { rows, rejected } = checkRows<InvestmentRow>(batch, InvestmentRowSchema, monthOf);
    const plan = await api.transaction(async (tx) => {
      const ids = await instrumentIds(
        tx,
        rows.map(({ instrument }) => instrument),
      );
      const mine = await tx.select().from(transactions).where(eq(transactions.connector, connector));
      const plan = planBatch(
        batch,
        rows,
        mine,
        ({ instrument, date, kind, quantity, amount, fees = 0 }) => ({
          ...{ date, kind, quantity, amount, fees },
          instrumentId: ids.get(instrumentKey(instrument)) as number,
        }),
        ({ date }) => monthOf({ date }),
      );
      for (const { id, version, values } of plan.changed)
        await tx
          .update(transactions)
          .set({ ...values, version: version + 1 })
          .where(eq(transactions.id, id));
      for (const chunk of chunks(plan.added.map((row) => ({ ...row, connector }))))
        await tx.insert(transactions).values(chunk);
      for (const chunk of chunks(plan.gone)) await tx.delete(transactions).where(inArray(transactions.id, chunk));
      return plan;
    });

    if (plan.months.length > 0) changed(plan.months);
    return {
      ...plan.counts,
      rejected: rejected.map(({ externalId, problem }) => ({ externalId, reason: `investments:ingest.${problem}` })),
    };
  };

/** `release`: a source's rows become rows entered by hand, which the user may change. */
export const releaseTransactions =
  (api: Pick<HostApi, "transaction">, changed: (months: string[]) => void) =>
  async ({ source }: { source: string }): Promise<ReleaseResult> => {
    const rows = await api.transaction((tx) =>
      tx
        .update(transactions)
        .set({ connector: null, externalId: null })
        .where(eq(transactions.connector, source))
        .returning({ date: transactions.date }),
    );
    if (rows.length > 0) changed([...new Set(rows.map(monthOf))].sort());
    return { released: rows.length, dropped: 0 };
  };

/** What tells an instrument from the others: its symbol on its exchange, if it has one. */
export const instrumentKey = ({ symbol, exchange }: { symbol: string; exchange?: string | null | undefined }) =>
  JSON.stringify([symbol, exchange ?? null]);

/** An instrument as a row that may create it describes it. */
export type NamedInstrument = InstrumentRef & { name?: string };

/**
 * The id of each instrument by its key; one nobody has yet is created as it
 * is described, by its symbol when it has no name. One that exists stays as
 * it is.
 */
export async function instrumentIds(
  tx: HostApi["db"],
  described: readonly NamedInstrument[],
): Promise<Map<string, number>> {
  const ids = new Map((await tx.select().from(instruments)).map((row) => [instrumentKey(row), row.id]));
  for (const { symbol, exchange = null, isin = null, name = symbol } of described) {
    const key = instrumentKey({ symbol, exchange });
    if (ids.has(key)) continue;
    const [created] = await tx
      .insert(instruments)
      .values({ name, symbol, exchange, isin })
      .returning({ id: instruments.id });
    ids.set(key, (created as { id: number }).id);
  }
  return ids;
}
