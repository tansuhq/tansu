import type { InvestmentKind, IsoDate, Money } from "@tansuhq/contracts";
import { roundMinor } from "@tansuhq/contracts";
import { inOrder, NOTHING, type Position, type Trade, trade } from "./position.ts";

// What a holding was worth on each day something is known about it. Pure:
// its callers read the tables and ask for the prices.

/** Where a price comes from: typed by the user, a price plugin, or the last trade. */
export type PriceSource = "hand" | "provider" | "trade";
export type Quote = { date: IsoDate; price: number; source: PriceSource };
export type Transaction = Trade & { kind: InvestmentKind; amount: Money; fees: Money };

/** A day with a trade or a new price, and the holding at its end; `quote` is null when no price is known yet. */
export type Day = Position & { date: IsoDate; quote: Quote | null; value: Money };

/** `units` at `price`, in minor units; `scale` is how many of them make one of the currency. */
export const worth = (units: number, price: number, scale: number): Money =>
  roundMinor(Math.min(units * price * scale, Number.MAX_SAFE_INTEGER));

/**
 * A holding's days, from its first trade on. The latest price on or before a
 * day counts; of several for one day, the one typed by hand, then a price
 * plugin's, then what was paid in the day's last trade. A day without units
 * is there only if they were sold on it.
 */
export function timeline(transactions: readonly Transaction[], quotes: readonly Quote[], scale: number): Day[] {
  const trades = Map.groupBy(
    inOrder(transactions.filter(({ kind }) => kind === "buy" || kind === "sell")),
    ({ date }) => date,
  );
  const quoted = new Map<IsoDate, Quote>();
  for (const quote of quotes) if (quote.source === "hand" || !quoted.has(quote.date)) quoted.set(quote.date, quote);

  const days: Day[] = [];
  let position = NOTHING;
  let quote: Quote | null = null;
  for (const date of [...new Set([...trades.keys(), ...quoted.keys()])].sort()) {
    const today = trades.get(date) ?? [];
    const before = position.units;
    for (const each of today) position = trade(position, each);
    quote = quoted.get(date) ?? tradePrice(today, scale) ?? diluted(quote, before, position.units, today);
    if (today.length === 0 && position.units === 0) continue;
    days.push({ ...position, date, quote, value: quote ? worth(position.units, quote.price, scale) : 0 });
  }
  return days;
}

/** What a unit changed hands for in the day's last trade that had a price. */
function tradePrice(trades: readonly Transaction[], scale: number): Quote | null {
  const last = trades.findLast(({ amount }) => amount > 0);
  return last ? { date: last.date, price: last.amount / last.quantity / scale, source: "trade" } : null;
}

/**
 * Units that came for nothing, as in a split, make each one worth less and
 * the whole worth the same. A price plugin's closes already count them.
 */
function diluted(quote: Quote | null, before: number, after: number, trades: readonly Transaction[]): Quote | null {
  if (!quote || quote.source === "provider" || before === 0 || !trades.some(({ kind }) => kind === "buy")) return quote;
  return { ...quote, price: (quote.price * before) / after };
}
