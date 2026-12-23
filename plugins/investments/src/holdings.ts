import type { IsoDate, PriceHistory, PriorityClient } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { asc, eq, lte } from "drizzle-orm";
import type { Instrument } from "./instruments.ts";
import { instruments, prices, transactions } from "./schema.ts";
import { type Day, type Quote, type Transaction, timeline } from "./timeline.ts";

type Api = Pick<HostApi, "db" | "clock" | "contracts" | "instance" | "logger">;

/** What the user should know about a holding's value: the price plugins' currency is not the instance's, or they failed. */
export type PriceProblem = "currency" | "unavailable" | null;
export type Holding = { instrument: Instrument; transactions: Transaction[]; days: Day[]; problem: PriceProblem };

/** The closes the price plugins have for an instrument. Without a usable one, the other prices do. */
async function providerQuotes(
  { contracts, instance, logger }: Api,
  { symbol, exchange, isin }: Instrument,
  range: { from: IsoDate; to: IsoDate },
): Promise<{ quotes: Quote[]; problem: PriceProblem }> {
  const client = contracts.get("price-history@1") as PriorityClient<PriceHistory> | null;
  const instrument = { symbol, ...(exchange && { exchange }), ...(isin && { isin }) };
  try {
    const answer = await client?.history({ instrument, ...range });
    if (!answer) return { quotes: [], problem: null };
    // One base currency (ADR 0019): a price in another is not converted, and never counts as one.
    if (answer.result.currency !== instance.baseCurrency) return { quotes: [], problem: "currency" };
    const quotes = answer.result.closes.map(({ date, close }): Quote => ({ date, price: close, source: "provider" }));
    return { quotes, problem: null };
  } catch (error) {
    logger.warn("no prices from the price plugins", { symbol, error: String(error) });
    return { quotes: [], problem: "unavailable" };
  }
}

/** Every instrument ever traded, or the one asked for, in creation order, day by day up to `until`. */
export async function readHoldings(api: Api, until: IsoDate, instrumentId: number | null = null): Promise<Holding[]> {
  const { db, instance } = api;
  const only = instrumentId === null ? undefined : eq(instruments.id, instrumentId);
  const [listed, rows, typed] = await Promise.all([
    db.select().from(instruments).where(only).orderBy(asc(instruments.id)),
    db.select().from(transactions).where(lte(transactions.date, until)).orderBy(asc(transactions.date)),
    db.select().from(prices).where(lte(prices.date, until)),
  ]);
  const [traded, byHand] = [rows, typed].map((table) =>
    Map.groupBy<number, { instrumentId: number }>(table, ({ instrumentId }) => instrumentId),
  ) as [Map<number, typeof rows>, Map<number, typeof typed>];

  const held = await Promise.all(
    listed.map(async (instrument): Promise<Holding | null> => {
      const own = traded.get(instrument.id) ?? [];
      const first = own.find(({ kind }) => kind === "buy" || kind === "sell");
      if (!first) return null;
      const { quotes, problem } = await providerQuotes(api, instrument, { from: first.date, to: until });
      const hand = (byHand.get(instrument.id) ?? []).map(({ date, price }): Quote => ({ date, price, source: "hand" }));
      const days = timeline(own, [...quotes, ...hand], 10 ** instance.currencyExponent);
      return { instrument, transactions: own, days, problem };
    }),
  );
  return held.filter((holding) => holding !== null);
}

/** Each instrument held today, as its table shows it. */
export const holdings = async (api: Api) => heldNow(await readHoldings(api, api.clock.today()));

/** Of the instruments read up to today, those still held, or sold beyond what was held. */
export function heldNow(all: readonly Holding[]) {
  return all.flatMap(({ instrument, days, problem }) => {
    const last = days.at(-1);
    if (!last || (last.units === 0 && last.short === 0)) return [];
    const { units, cost, value, quote, short } = last;
    const { id, name, symbol } = instrument;
    return [
      {
        ...{ id, name, symbol, units, cost, value },
        price: quote?.price ?? null,
        priceDate: quote?.date ?? null,
        priceSource: quote?.source ?? null,
        gain: value - cost,
        gainRate: cost > 0 ? (value - cost) / cost : null,
        note: short > 0 ? "oversold" : (problem ?? (quote ? null : "noPrice")),
      },
    ];
  });
}
