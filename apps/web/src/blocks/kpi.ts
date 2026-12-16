import { type FormatOptions, formatValue } from "@tansuhq/ui";
import type { KpiData, KpiSpec } from "@tansuhq/ui/spec";

export type Delta = { text: string; role: "good" | "bad" | "neutral" };

/**
 * The change from `previous` to `value`, coloured by the spec's `good`: with
 * `good: "down"` a fall is good news. No `previous`, no delta; no `good`, or
 * no change, is neutral.
 */
export function kpiDelta(spec: Pick<KpiSpec, "format" | "good">, data: KpiData, options: FormatOptions): Delta | null {
  if (data.value === null || data.previous === null || data.previous === undefined) return null;
  const change = data.value - data.previous;
  const sign = change > 0 ? "+" : "";
  const text = `${sign}${formatValue(spec.format, change, options)}`;
  if (change === 0 || !spec.good) return { text, role: "neutral" };
  return { text, role: change > 0 === (spec.good === "up") ? "good" : "bad" };
}

export const DELTA_CLASS: Record<Delta["role"], string> = {
  good: "text-good",
  bad: "text-bad",
  neutral: "text-text-muted",
};
