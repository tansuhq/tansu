import {
  InstrumentRefSchema,
  type InvestmentRow,
  InvestmentRowSchema,
  IsoDateSchema,
  type PricePoint,
} from "@tansuhq/contracts";
import {
  type CsvValue,
  chunks,
  type ExportTable,
  type HostApi,
  type ImportResult,
  type PluginExport,
} from "@tansuhq/sdk";
import { asc, eq } from "drizzle-orm";
import { instrumentIds, instrumentKey, type NamedInstrument } from "./ingest.ts";
import { MAX_NAME } from "./instruments.ts";
import { isPrice } from "./prices.ts";
import { instruments, prices, transactions } from "./schema.ts";

// The plugin's part of the instance's export, and its way back. Rows carry
// no ids: another instance has its own. An instrument goes by its symbol and
// exchange, a transaction by what it says.

const REF = { symbol: instruments.symbol, exchange: instruments.exchange };

/** `api.exportData`: `instruments` in creation order, `transactions` and `prices` by date. */
export const exportInvestments = async ({ db }: Pick<HostApi, "db">): Promise<ExportTable[]> => [
  {
    name: "instruments",
    format: "csv",
    rows: await db
      .select({ ...REF, name: instruments.name, isin: instruments.isin })
      .from(instruments)
      .orderBy(asc(instruments.id)),
  },
  {
    name: "transactions",
    format: "csv",
    rows: await db
      .select({
        date: transactions.date,
        kind: transactions.kind,
        ...REF,
        quantity: transactions.quantity,
        amount: transactions.amount,
        fees: transactions.fees,
        connector: transactions.connector,
        externalId: transactions.externalId,
      })
      .from(transactions)
      .innerJoin(instruments, eq(instruments.id, transactions.instrumentId))
      .orderBy(asc(transactions.date), asc(transactions.id)),
  },
  {
    name: "prices",
    format: "csv",
    rows: await db
      .select({ date: prices.date, ...REF, price: prices.price })
      .from(prices)
      .innerJoin(instruments, eq(instruments.id, prices.instrumentId))
      .orderBy(asc(prices.date), asc(prices.id)),
  },
];

type Line = Readonly<Record<string, CsvValue>>;
const rowsOf = (data: PluginExport, name: string): readonly Line[] => {
  const table = data.tables.find((each) => each.name === name);
  return table?.format === "csv" ? table.rows : [];
};
/** Each line of a table as `read` sees it, without those it cannot read. */
const readAll = <T>(data: PluginExport, name: string, read: (line: Line) => T | null): T[] =>
  rowsOf(data, name)
    .map(read)
    .filter((row) => row !== null);

const given = (line: Line) => Object.fromEntries(Object.entries(line).filter(([, value]) => value !== null));

const readInstrument = ({ name, ...line }: Line): NamedInstrument | null => {
  const ref = InstrumentRefSchema.safeParse(given(line));
  if (!ref.success) return null;
  const text = typeof name === "string" ? name.trim() : "";
  if (text.length > MAX_NAME) return null;
  return text === "" ? ref.data : { ...ref.data, name: text };
};

type Imported = InvestmentRow & { connector: string | null; externalId: string | null };
const readTransaction = ({ connector = null, externalId = null, symbol, exchange, ...line }: Line): Imported | null => {
  const instrument = given({ symbol: symbol ?? null, exchange: exchange ?? null });
  const parsed = InvestmentRowSchema.safeParse({ ...given(line), instrument });
  // A connector's row has both, one entered by hand neither.
  const marked = [connector, externalId].every((mark) => typeof mark === "string" && mark !== "");
  if (!parsed.success || !(marked || (connector === null && externalId === null))) return null;
  return { ...parsed.data, connector: connector as string | null, externalId: externalId as string | null };
};

const readPrice = ({ date, price, ...line }: Line) => {
  const instrument = readInstrument(line);
  const day = IsoDateSchema.safeParse(date);
  return instrument && day.success && isPrice(price) ? { instrument, date: day.data, price } : null;
};

type Row = Omit<typeof transactions.$inferInsert, "id" | "version">;
/** A connector's own name for a row, or everything one entered by hand says: two of those may be the same trade made twice. */
const keyOf = (row: Row) =>
  JSON.stringify(
    row.connector == null
      ? [row.instrumentId, row.date, row.kind, row.quantity, row.amount, row.fees ?? 0]
      : [row.connector, row.externalId],
  );
const priceKey = ({ instrumentId, date }: { instrumentId: number } & Pick<PricePoint, "date">) =>
  `${instrumentId} ${date}`;

/**
 * `api.importData`: adds what this instance lacks, in one transaction, and
 * changes nothing it has: an instrument keeps its name, a day the price it
 * has. Transactions entered by hand are counted: two equal ones in the file
 * and one here add one. The result counts transactions, prices and the
 * instruments added.
 */
export const importInvestments =
  (api: Pick<HostApi, "transaction">, changed: () => void) =>
  async (data: PluginExport): Promise<ImportResult> => {
    const described = readAll(data, "instruments", readInstrument);
    const trades = readAll(data, "transactions", readTransaction);
    const typed = readAll(data, "prices", readPrice);
    const lines = rowsOf(data, "transactions").length + rowsOf(data, "prices").length;

    const result = await api.transaction(async (tx) => {
      const before = (await tx.select({ id: instruments.id }).from(instruments)).length;
      const ids = await instrumentIds(tx, [...described, ...[...trades, ...typed].map(({ instrument }) => instrument)]);
      const idOf = (instrument: NamedInstrument) => ids.get(instrumentKey(instrument)) as number;

      const here = new Map<string, number>();
      for (const key of (await tx.select().from(transactions)).map(keyOf)) here.set(key, (here.get(key) ?? 0) + 1);
      const missing: Row[] = [];
      for (const { instrument, ...values } of trades) {
        const row = { ...values, instrumentId: idOf(instrument) };
        const key = keyOf(row);
        const left = here.get(key) ?? 0;
        // One of a connector's is here for good; one by hand stands for one line.
        if (row.connector === null) here.set(key, left - 1);
        else here.set(key, 1);
        if (left <= 0) missing.push(row);
      }
      for (const chunk of chunks(missing)) await tx.insert(transactions).values(chunk);

      const priced = new Set((await tx.select().from(prices)).map(priceKey));
      const unpriced: (typeof prices.$inferInsert)[] = [];
      for (const { instrument, date, price } of typed) {
        const row = { instrumentId: idOf(instrument), date, price };
        if (priced.has(priceKey(row))) continue;
        priced.add(priceKey(row));
        unpriced.push(row);
      }
      for (const chunk of chunks(unpriced)) await tx.insert(prices).values(chunk);

      const written = missing.length + unpriced.length;
      return { inserted: written + ids.size - before, updated: 0, skipped: lines - written };
    });
    if (result.inserted > 0) changed();
    return result;
  };
