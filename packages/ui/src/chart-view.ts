import { createElement, useEffect, useRef } from "react";
import { mountChart } from "./echarts.ts";

/**
 * A chart through the one wrapper: `option` comes from an option builder in
 * this package, never from a plugin's spec directly. `label` names the chart
 * for assistive technology. Pass the same `option` object until the chart
 * should change: a new one redraws it.
 */
export function Chart({ option, label }: { option: Record<string, unknown>; label: string }) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => mountChart(element.current, option).stop, [option]);
  // Written without JSX: the package builds with plain tsc and no JSX settings.
  return createElement("div", { ref: element, role: "img", "aria-label": label, className: "h-64 w-full" });
}
