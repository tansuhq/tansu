import { type ChartColours, chartColours } from "@tansuhq/ui";
import type { CartesianData, ChartData, ChartSpec, PieData, SankeyData, TreemapData } from "@tansuhq/ui/spec";
import { ROLES } from "@tansuhq/ui/spec";

// The `chart` block's glue between the page and @tansuhq/ui's option
// builders: what counts as empty, and the active theme's colours, read
// again whenever the root's `data-mode` or `data-theme` changes.

/** Nothing to draw: no x values or every value missing; no items, or no links. */
export function chartEmpty(kind: ChartSpec["chart"]["kind"], data: ChartData): boolean {
  switch (kind) {
    case "pie":
    case "treemap":
      return (data as PieData | TreemapData).items.length === 0;
    case "sankey":
      return (data as SankeyData).links.length === 0;
    default: {
      const { x, series } = data as CartesianData;
      return x.length === 0 || series.every((item) => item.values.every((value) => value === null));
    }
  }
}

/** The series keys a cartesian chart's data lacks: it still draws, with those series empty, and the author is told. */
export function missingSeries(spec: Pick<ChartSpec, "chart">, data: ChartData): string[] {
  if (!("series" in spec.chart)) return [];
  const keys = new Set((data as CartesianData).series.map((series) => series.key));
  return spec.chart.series.filter((series) => !keys.has(series.key)).map((series) => series.key);
}

type Root = { readonly dataset: DOMStringMap } | null;

/** The theme's chart colours on `root`, through `read` (getComputedStyle); blank without a document. */
export function themeColours(root: Root, read?: (property: string) => string): ChartColours {
  return chartColours(root && read ? read : () => "", ROLES);
}

/** A comparable snapshot of what the chart colours depend on: the mode and the theme. */
export const modeOf = (root: Root) => `${root?.dataset.mode ?? ""}/${root?.dataset.theme ?? ""}`;

/**
 * Calls `listener` whenever `data-mode` or `data-theme` changes on `root`, as
 * a colour-scheme or theme switch does. Returns the function that stops it.
 */
export function watchMode(
  root: Node | null,
  listener: () => void,
  Observer: typeof MutationObserver | undefined = globalThis.MutationObserver,
): () => void {
  if (!root || !Observer) return () => {};
  const observer = new Observer(listener);
  observer.observe(root, { attributes: true, attributeFilter: ["data-mode", "data-theme"] });
  return () => observer.disconnect();
}
