import type { MonthlyIncome, SingleClient } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { categorySums } from "./pareto.ts";
import { chartMonths } from "./range.ts";

type Node = { key: string; label: string; order?: number };
type Link = { source: string; target: string; value: number };
export type Flow = { nodes: Node[]; links: Link[] };
/** What a source or a category moved: positive in its usual direction. */
type Item = Node & { amount: number };

const TOTAL = "total";
// Labels are data to the shell, which translates only keys: these are in the
// instance's language, as the pareto's "No merchant" is.
const LABELS = {
  en: { total: "Available", saved: "Saved", drawn: "Drawn from savings" },
  it: { total: "Disponibile", saved: "Risparmiato", drawn: "Preso dai risparmi" },
};

/**
 * Income flowing into categories as a sankey, through one node: money has no
 * mark, so which source paid which category is not something to invent. What
 * comes in equals what goes out: the difference is saved, or drawn from
 * savings. A category with more refunds than spending is on the side of what
 * comes in, a source with more corrections than income on the other.
 */
export function flow(sources: Item[], categories: Item[], labels: (typeof LABELS)["en"]): Flow {
  const incoming = [
    ...sources.filter(({ amount }) => amount > 0),
    ...categories.filter(({ amount }) => amount < 0).map((item) => ({ ...item, amount: -item.amount })),
  ];
  const outgoing = [
    ...categories.filter(({ amount }) => amount > 0),
    ...sources.filter(({ amount }) => amount < 0).map((item) => ({ ...item, amount: -item.amount })),
  ];
  const sum = (items: Item[]) => items.reduce((total, { amount }) => total + amount, 0);
  const left = sum(incoming) - sum(outgoing);
  if (left > 0) outgoing.push({ key: "saved", label: labels.saved, amount: left });
  if (left < 0) incoming.push({ key: "drawn", label: labels.drawn, amount: -left });
  if (incoming.length === 0) return { nodes: [], links: [] };
  const node = ({ amount: _amount, ...rest }: Item): Node => rest;
  return {
    nodes: [...incoming.map(node), { key: TOTAL, label: labels.total }, ...outgoing.map(node)],
    links: [
      ...incoming.map(({ key, amount }) => ({ source: key, target: TOTAL, value: amount })),
      ...outgoing.map(({ key, amount }) => ({ source: TOTAL, target: key, value: amount })),
    ],
  };
}

/**
 * The chart's data over the months asked for, up to the current one, or the
 * last twelve. A string says what is wrong with the query; without an income
 * plugin the block shows a message (docs/ui/declarative-spec.md, degraded data).
 */
export async function incomeFlow(
  api: Pick<HostApi, "db" | "clock" | "contracts" | "instance">,
  query: Record<string, string | undefined>,
): Promise<Flow | { unavailable: string } | string> {
  const range = chartMonths(query, api.clock.month());
  if (typeof range === "string") return range;
  const income = api.contracts.get("monthly-income@1") as SingleClient<MonthlyIncome> | null;
  if (!income) return { unavailable: "expenses:unavailable.income" };
  if (range.from > range.to) return { nodes: [], links: [] };

  const [months, names, spent] = await Promise.all([income.series(range), income.sources(), categorySums(api, range)]);
  const received = new Map<string, number>();
  for (const { sourceId, amount } of months.flatMap(({ bySource }) => bySource))
    received.set(sourceId, (received.get(sourceId) ?? 0) + amount);
  return flow(
    // Every id in the series is one of the sources: the contract says so.
    names.map(({ id, name }) => ({ key: `source:${id}`, label: name, amount: received.get(id) ?? 0 })),
    spent.map(({ id, label, amount }) => ({ key: `category:${id}`, label, order: id, amount })),
    LABELS[api.instance.language === "it" ? "it" : "en"],
  );
}
