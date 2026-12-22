import { addMonths } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { and, eq, sql } from "drizzle-orm";
import { nameKey } from "./names.ts";
import { inRange, RANGE_PROBLEM, type Range, readRange } from "./range.ts";
import { categories, transactions } from "./schema.ts";

const LIMIT = 20;
const MAX_LIMIT = 500;
const MAX_LAST = 600;

// A row's label is data to the shell, which translates only keys, so this one
// is written in the instance's language, as the starter categories are.
const NO_MERCHANT = { en: "No merchant", it: "Senza esercente" };

export type ParetoQuery = { by: "merchant" | "category"; range: Range; limit: number };
export type ParetoItem = {
  id: string;
  label: string;
  /** Net of refunds, and more than zero. */
  amount: number;
  /** The part of `total` it makes, and the part it makes with every item before it. */
  share: number;
  cumulative: number;
};
export type Pareto = {
  rows: ParetoItem[];
  /** What all the items make, the ones past the limit included. */
  total: number;
  /** The items whose refunds match or exceed their spending: not in `total`. */
  leftOut: { items: number; amount: number };
};

/**
 * The query string of the pareto routes, checked; a string says what is wrong
 * with it. `last` months, the current one included, stand in for a range: a
 * Home widget has no filters.
 */
export function readParetoQuery(query: Record<string, string | undefined>, now: string): ParetoQuery | string {
  const by = query.by || "category";
  if (by !== "merchant" && by !== "category") return "by is merchant or category";
  const last = Number(query.last || 1);
  if (!Number.isInteger(last) || last < 1 || last > MAX_LAST) return `last is 1 to ${MAX_LAST}`;
  const range = query.last ? { from: addMonths(now, 1 - last), to: now } : readRange(query);
  if (!range) return RANGE_PROBLEM;
  const limit = Number(query.limit || LIMIT);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return `limit is 1 to ${MAX_LIMIT}`;
  return { by, range, limit };
}

const amount = sql<number>`sum(${transactions.amount})`.mapWith(Number);

/** What each category with transactions in `range` made, net of refunds, in creation order. */
export const categorySums = ({ db }: Pick<HostApi, "db">, range: Range) =>
  db
    .select({ id: categories.id, label: categories.name, amount })
    .from(transactions)
    .innerJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(...inRange(range)))
    .groupBy(categories.id)
    .orderBy(categories.id);

/** Who the money goes to: the items by descending spending, the largest first. */
export async function pareto(
  { db, instance }: Pick<HostApi, "db" | "instance">,
  { by, range, limit }: ParetoQuery,
): Promise<Pareto> {
  const sums: { id: string; label: string; amount: number }[] = [];
  if (by === "category") {
    for (const { id, ...item } of await categorySums({ db }, range)) sums.push({ ...item, id: String(id) });
  } else {
    // Spellings that differ only in case are one merchant, under the first of them.
    const found = await db
      .select({ merchant: transactions.merchant, amount })
      .from(transactions)
      .where(and(...inRange(range)))
      .groupBy(transactions.merchant)
      .orderBy(transactions.merchant);
    const merged = new Map<string, { id: string; label: string; amount: number }>();
    for (const { merchant, amount: sum } of found) {
      // Merchants are never empty, so the empty id is free for their absence.
      const id = merchant === null ? "" : nameKey(merchant);
      const label = merchant ?? NO_MERCHANT[instance.language === "it" ? "it" : "en"];
      const item = merged.get(id) ?? { id, label, amount: 0 };
      item.amount += sum;
      merged.set(id, item);
    }
    sums.push(...merged.values());
  }

  const spent = sums.filter((item) => item.amount > 0).sort((a, b) => b.amount - a.amount);
  const total = spent.reduce((sum, item) => sum + item.amount, 0);
  const all = sums.reduce((sum, item) => sum + item.amount, 0);
  let before = 0;
  const rows = spent.slice(0, limit).map((item) => {
    before += item.amount;
    return { ...item, share: item.amount / total, cumulative: before / total };
  });
  return { rows, total, leftOut: { items: sums.length - spent.length, amount: all - total } };
}

/** The categories as a pie's items: `order` is the id, so each keeps its colour. */
export const categoryPie = ({ rows }: Pareto) => ({
  items: rows.map(({ id, label, amount }) => ({ key: id, label, value: amount, order: Number(id) })),
});

/** The same as a chart: a bar per item, and the line of the cumulative share. */
export const paretoChart = ({ rows }: Pareto) => ({
  x: rows.map((item) => item.label),
  series: [
    { key: "amount", values: rows.map((item) => item.amount) },
    { key: "cumulative", values: rows.map((item) => item.cumulative) },
  ],
});
