import { type InvestmentKind, type IsoDate, type Money, roundMinor } from "@tansuhq/contracts";

// What an instrument's trades add up to. Pure: no table, no clock.

/** The part of a transaction that moves units. */
export type Trade = { id: number; date: IsoDate; kind: InvestmentKind; quantity: number };

/** The order trades count in: by day, what comes in before what goes out, then as entered. */
export const inOrder = <T extends Trade>(trades: readonly T[]): T[] =>
  [...trades].sort(
    (a, b) =>
      (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) ||
      Number(a.kind === "sell") - Number(b.kind === "sell") ||
      a.id - b.id,
  );

/**
 * `held` after selling `quantity` of it, and how many units were not there.
 * Units are floating point: what is left below a billionth, or below what a
 * sum of this size can tell, is nothing.
 */
export function take(held: number, quantity: number): { left: number; short: number } {
  const nothing = Math.max(1e-9, Math.max(held, quantity) * 1e-12);
  const left = held - quantity;
  if (Math.abs(left) <= nothing) return { left: 0, short: 0 };
  return left > 0 ? { left, short: 0 } : { left: 0, short: -left };
}

/** How many units were sold over time without being held. */
export function shortfall(trades: readonly Trade[]): number {
  let held = 0;
  let missing = 0;
  for (const { kind, quantity } of inOrder(trades)) {
    if (kind === "buy") held += quantity;
    if (kind !== "sell") continue;
    const { left, short } = take(held, quantity);
    held = left;
    missing += short;
  }
  return missing;
}

/** Units held and what they cost, purchase fees included, at the average cost of all that was bought. */
export type Position = { units: number; cost: Money; short: number };
export const NOTHING: Position = { units: 0, cost: 0, short: 0 };

/** The position after a purchase or a sale. A sale takes away its share of the cost, whatever it brought. */
export function trade(
  { units, cost, short }: Position,
  { kind, quantity, amount, fees }: Omit<Trade, "id" | "date"> & { amount: Money; fees: Money },
): Position {
  if (kind === "buy") return { units: units + quantity, cost: cost + amount + fees, short };
  const { left, short: missing } = take(units, quantity);
  return { units: left, cost: left === 0 ? 0 : roundMinor((cost * left) / units), short: short + missing };
}
