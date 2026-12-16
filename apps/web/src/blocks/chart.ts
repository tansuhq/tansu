import { type ChartColours, chartColours } from "@tansuhq/ui";
import { type ChartData, type ChartSpec, ROLES } from "@tansuhq/ui/spec";

// The `chart` block's glue between the page and @tansuhq/ui's option
// builders: what counts as empty, and the active theme's colours, read
// again whenever the root's `data-mode` changes.

/** No x values, or every value of every series missing. */
export const chartEmpty = (data: ChartData) =>
  data.x.length === 0 || data.series.every((series) => series.values.every((value) => value === null));

/** The series keys a chart's data lacks: it still draws, with those series empty, and the author is told. */
export function missingSeries(spec: Pick<ChartSpec, "chart">, data: ChartData): string[] {
  const keys = new Set(data.series.map((series) => series.key));
  return spec.chart.series.filter((series) => !keys.has(series.key)).map((series) => series.key);
}

type Root = { readonly dataset: DOMStringMap } | null;

/** The theme's chart colours on `root`, through `read` (getComputedStyle); blank without a document. */
export function themeColours(root: Root, read?: (property: string) => string): ChartColours {
  return chartColours(root && read ? read : () => "", ROLES);
}

/** A comparable snapshot of what the chart colours depend on. */
export const modeOf = (root: Root) => root?.dataset.mode ?? "";

/**
 * Calls `listener` whenever `data-mode` changes on `root`, as a theme or
 * colour-scheme switch does. Returns the function that stops it.
 */
export function watchMode(
  root: Node | null,
  listener: () => void,
  Observer: typeof MutationObserver | undefined = globalThis.MutationObserver,
): () => void {
  if (!root || !Observer) return () => {};
  const observer = new Observer(listener);
  observer.observe(root, { attributes: true, attributeFilter: ["data-mode"] });
  return () => observer.disconnect();
}
