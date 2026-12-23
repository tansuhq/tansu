import { InstrumentRefSchema } from "@tansuhq/contracts";
import { type FormBody, type HostApi, invalid, type Refusal } from "@tansuhq/sdk";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { instruments, prices, transactions } from "./schema.ts";

export const MAX_NAME = 100;

type Versioned = { id: number; version: number };
export type Instrument = typeof instruments.$inferSelect;
type Values = Pick<Instrument, "name" | "symbol" | "exchange" | "isin">;

export type InstrumentStore = ReturnType<typeof instrumentStore>;

/** The row for a symbol on an exchange, which together tell instruments apart. */
export const sameInstrument = ({ symbol, exchange }: { symbol: string; exchange?: string | null | undefined }) =>
  and(
    eq(instruments.symbol, symbol),
    exchange == null ? isNull(instruments.exchange) : eq(instruments.exchange, exchange),
  );

/** `changed` hears of each write: an instrument touches every month it has. */
export function instrumentStore(api: Pick<HostApi, "db" | "transaction">, changed: () => void) {
  const { db } = api;
  const find = async (id: number) => (await db.select().from(instruments).where(eq(instruments.id, id)).limit(1))[0];

  const readValues = async (body: FormBody, except = 0): Promise<Values | Refusal> => {
    // A form sends a field left empty as null.
    const given = Object.entries({ symbol: body.symbol, exchange: body.exchange, isin: body.isin }).filter(
      ([, value]) => value !== null && value !== "",
    );
    const ref = InstrumentRefSchema.safeParse(Object.fromEntries(given));
    const wrong = ref.success ? [] : ref.error.issues.map(({ path }) => String(path[0]));
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length > MAX_NAME) wrong.push("name");
    if (!ref.success || wrong.length > 0)
      return {
        refused: "invalid",
        fields: Object.fromEntries(wrong.map((field) => [field, `investments:errors.${field}`])),
      };
    const { symbol, exchange = null, isin = null } = ref.data;
    const taken = await db
      .select({ id: instruments.id })
      .from(instruments)
      .where(and(sameInstrument(ref.data), ne(instruments.id, except)))
      .limit(1);
    if (taken.length > 0) return invalid("symbol", "investments:errors.taken");
    return { name: name || symbol, symbol, exchange, isin };
  };

  return {
    find,

    /** Every instrument in creation order. */
    list: () => db.select().from(instruments).orderBy(asc(instruments.id)),

    async add(body: FormBody): Promise<{ id: number } | Refusal> {
      const values = await readValues(body);
      if ("refused" in values) return values;
      const [row] = await db.insert(instruments).values(values).returning({ id: instruments.id });
      changed();
      return row as { id: number };
    },

    async change({ id, version }: Versioned, body: FormBody): Promise<Versioned | Refusal> {
      if (!(await find(id))) return { refused: "missing" };
      const values = await readValues(body, id);
      if ("refused" in values) return values;
      const [written] = await db
        .update(instruments)
        .set({ ...values, version: version + 1 })
        .where(and(eq(instruments.id, id), eq(instruments.version, version)))
        .returning({ id: instruments.id, version: instruments.version });
      if (!written) return { refused: "stale" };
      changed();
      return written;
    },

    /** Deletes an instrument; one with transactions or prices only when `withRecords` says they go too. */
    async remove({ id, version }: Versioned, { withRecords }: FormBody): Promise<{ id: number } | Refusal> {
      const instrument = await find(id);
      if (!instrument) return { refused: "missing" };
      if (instrument.version !== version) return { refused: "stale" };
      if (withRecords !== true) {
        const used = await Promise.all(
          [transactions, prices].map((table) =>
            db.select({ id: table.id }).from(table).where(eq(table.instrumentId, id)).limit(1),
          ),
        );
        if (used.flat().length > 0) return invalid("withRecords", "investments:errors.inUse");
      }
      await api.transaction(async (tx) => {
        await tx.delete(prices).where(eq(prices.instrumentId, id));
        await tx.delete(transactions).where(eq(transactions.instrumentId, id));
        await tx.delete(instruments).where(eq(instruments.id, id));
      });
      changed();
      return { id };
    },
  };
}
