import type { InvestmentKind, IsoDate, Money } from "@tansuhq/contracts";
import { roundMinor } from "@tansuhq/contracts";
import { inOrder, NOTHING, type Position, type Trade, trade } from "./position.ts";

// What a holding was worth on each day something is known about it. Pure:
// its callers read the tables and ask for the prices.

/** Where a price comes from: typed by the user, a price plugin, or the last trade. */
export type PriceSource = "hand" | "provider" | "trade";
export type Quote = { date: IsoDate; price: number; source: PriceSource };
export type Transaction = Trade & { kind: InvestmentKind; amount: Money; fees: Money };

/**
 * A day with a trade or a new price, and the holding at its end. `quote` is
 * null when no price is known yet. `growth` is what one unit held since the
 * price before is worth now, against then: 1.02 is 2% more.
 */
export type Day = Position & { date: IsoDate; quote: Quote | null; value: Money; growth: number };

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
  let quote = null as Quote | null;
  for (const date of [...new Set([...trades.keys(), ...quoted.keys()])].sort()) {
    const today = trades.get(date) ?? [];
    const split = dilution(position.units, today);
    for (const each of today) position = trade(position, each);
    const before = quote;
    // A price plugin's closes already count the units a split adds.
    const diluted: number = before && before.source !== "provider" ? split : 1;
    quote = quoted.get(date) ?? tradePrice(today, scale) ?? (before && { ...before, price: before.price / diluted });
    if (today.length === 0 && position.units === 0) continue;
    const value = quote ? worth(position.units, quote.price, scale) : 0;
    days.push({
      ...position,
      date,
      quote,
      value,
      growth: before && quote ? (quote.price * diluted) / before.price : 1,
    });
  }
  return days;
}

/** What a unit changed hands for in the day's last trade that had a price. */
function tradePrice(trades: readonly Transaction[], scale: number): Quote | null {
  const last = trades.findLast(({ amount }) => amount > 0);
  return last ? { date: last.date, price: last.amount / last.quantity / scale, source: "trade" } : null;
}

/**
 * How many units each one held became: those that came for nothing, as in a
 * split, make each one worth less and the whole worth the same.
 */
function dilution(held: number, trades: readonly Transaction[]): number {
  if (held === 0) return 1;
  const free = trades.filter(({ kind, amount }) => kind === "buy" && amount === 0);
  return free.reduce((units, { quantity }) => units + quantity, held) / held;
}
