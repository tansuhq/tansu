import { createElement, useEffect, useMemo, useRef } from "react";
import { chartTable } from "./chart.ts";
import { mountChart } from "./echarts.ts";

// Written without JSX: the package builds with plain tsc and no JSX settings.

/** The chart's numbers as a table that only assistive technology meets: hidden by its box, since a table grows past any width it is given. */
function ChartNumbers({ option, label }: { option: Record<string, unknown>; label: string }) {
  const { head, rows } = useMemo(() => chartTable(option), [option]);
  const cells = ([first, ...rest]: string[]) => [
    createElement("th", { key: "name", scope: "row" }, first),
    ...rest.map((text, index) => createElement("td", { key: index }, text)),
  ];
  return createElement(
    "table",
    null,
    createElement("caption", null, label),
    head.length > 0
      ? createElement(
          "thead",
          null,
          createElement(
            "tr",
            null,
            // The corner names nothing: a header cell there would have no words.
            head.map((text, index) =>
              createElement(text ? "th" : "td", { key: index, ...(text ? { scope: "col" } : {}) }, text),
            ),
          ),
        )
      : null,
    createElement(
      "tbody",
      null,
      rows.map((row, index) => createElement("tr", { key: index }, cells(row))),
    ),
  );
}

/**
 * A chart through the one wrapper: `option` comes from an option builder in
 * this package, never from a plugin's spec directly. `label` names the chart
 * for assistive technology, which also gets its numbers as a table. Pass the
 * same `option` object until the chart should change: a new one redraws it.
 */
export function Chart({ option, label }: { option: Record<string, unknown>; label: string }) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => mountChart(element.current, option).stop, [option]);
  // Positioned, so that the hidden table stays inside whatever scrolls the chart.
  return createElement(
    "div",
    { className: "relative" },
    createElement("div", { ref: element, role: "img", "aria-label": label, className: "h-64 w-full" }),
    createElement("div", { className: "sr-only" }, createElement(ChartNumbers, { option, label })),
  );
}
