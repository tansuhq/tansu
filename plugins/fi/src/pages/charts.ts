import type { CartesianChart, CartesianData } from "@tansuhq/ui/spec";
import type { Answer } from "../answer.ts";
import { columns, thin, trajectoryLines } from "../lines.ts";

// The page's charts as the shell's own chart specs, drawn by the one wrapper.

export type Drawing = { chart: CartesianChart; data: CartesianData };

const MONEY = { format: "money-compact" } as const;
const BY_MONTH = { format: "month" } as const;
const label = (key: string) => `fi:series.${key}`;

/** What is owned, month by month. */
export function assetsChart(simulation: NonNullable<Answer["simulation"]>): Drawing {
  const rows = thin(simulation.months);
  return {
    chart: {
      kind: "area",
      x: BY_MONTH,
      y: MONEY,
      series: [
        { key: "cash", label: label("cash"), role: "neutral", stack: "assets" },
        { key: "investments", label: label("investments"), role: "id-1", stack: "assets" },
        { key: "fund", label: label("fund"), role: "id-4", stack: "assets" },
      ],
    },
    data: { x: rows.map(({ month }) => month), series: columns(rows, ["cash", "investments", "fund"]) },
  };
}

const SOURCES = ["pension", "other", "fund", "cash", "investments"] as const;

/** Where each year without work gets its money, against what it costs; a year of work has no bar. */
export function sourcesChart(simulation: NonNullable<Answer["simulation"]>): Drawing {
  const years = new Map<string, Record<(typeof SOURCES)[number] | "spent", number>>();
  for (const { month, spent, sources } of simulation.months) {
    if (!sources || spent === null) continue;
    const year = month.slice(0, 4);
    const sum = years.get(year) ?? { pension: 0, other: 0, fund: 0, cash: 0, investments: 0, spent: 0 };
    for (const key of SOURCES) sum[key] += sources[key];
    sum.spent += spent;
    years.set(year, sum);
  }
  const rows = [...years.values()];
  return {
    chart: {
      kind: "bar",
      y: MONEY,
      series: [
        { key: "pension", label: label("pension"), role: "id-3", stack: "sources" },
        { key: "other", label: label("other"), role: "id-7", stack: "sources" },
        { key: "fund", label: label("fund"), role: "id-4", stack: "sources" },
        { key: "cash", label: label("cash"), role: "neutral", stack: "sources" },
        { key: "investments", label: label("investments"), role: "id-1", stack: "sources" },
        { key: "spent", label: label("spent"), role: "ink", kind: "line" },
      ],
    },
    data: { x: [...years.keys()], series: columns(rows, [...SOURCES, "spent"]) },
  };
}

/** What can be spent against the target, so far and at today's pace. */
export function trajectoryChart(trajectory: NonNullable<Answer["trajectory"]>): Drawing {
  return {
    chart: {
      kind: "line",
      x: BY_MONTH,
      y: MONEY,
      series: [
        { key: "investable", label: label("investable"), role: "id-1" },
        { key: "projection", label: label("projection"), role: "id-1", dashed: true },
        { key: "target", label: label("target"), role: "ink" },
      ],
    },
    data: trajectoryLines(trajectory),
  };
}

/** How many months of life the assets would pay for. */
export function runwayChart(runway: NonNullable<Answer["runway"]>): Drawing {
  const rows = thin(runway);
  return {
    chart: {
      kind: "line",
      x: BY_MONTH,
      y: { format: "number", decimals: 0 },
      series: [
        { key: "total", label: label("allSpending"), role: "ink" },
        { key: "fixed", label: label("fixedSpending"), role: "id-1" },
      ],
    },
    data: { x: rows.map(({ month }) => month), series: columns(rows, ["total", "fixed"]) },
  };
}
