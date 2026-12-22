import { BarChart, LineChart, PieChart, SankeyChart, TreemapChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { type EChartsCoreOption, type EChartsType, init, use } from "echarts/core";
import { LabelLayout } from "echarts/features";
import { SVGRenderer } from "echarts/renderers";

// The one ECharts wrapper (ADR 0009, rule 25): only the chart kinds and
// components the spec uses are registered (LabelLayout runs a series' `labelLayout`), and every chart draws as SVG.

use([
  LineChart,
  BarChart,
  PieChart,
  TreemapChart,
  SankeyChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  LabelLayout,
  SVGRenderer,
]);

export type Mounted = { chart: EChartsType; stop: () => void };

/**
 * What to do each time the element's size may have changed: measure it again,
 * and draw the first time it has one. A page may mount a chart before its styles arrive, and
 * ECharts fails on a sankey without width or height. Hidden again, it waits.
 */
export function onSize(size: () => { width: number; height: number }, draw: () => void, resize: () => void) {
  let drawn = false;
  return () => {
    const { width, height } = size();
    if (width <= 0 || height <= 0) return;
    resize();
    if (!drawn) draw();
    drawn = true;
  };
}

/**
 * Draws `option` into `element` and follows the element's size. With a null
 * element and `size`, draws off-screen for `renderToSVGString` (tests, SSR).
 * `stop` disposes of the chart.
 */
export function mountChart(
  element: HTMLElement | null,
  option: EChartsCoreOption,
  size?: { width: number; height: number },
): Mounted {
  const chart = init(element, null, { renderer: "svg", ...(element ? {} : { ssr: true, ...size }) });
  const update = onSize(
    () => (element ? { width: element.clientWidth, height: element.clientHeight } : (size ?? { width: 0, height: 0 })),
    () => chart.setOption(option, { notMerge: true }),
    // Off-screen there is no element to measure: the size stays the one given.
    () => element && chart.resize(),
  );
  update();
  const observer = element && typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : undefined;
  if (element) observer?.observe(element);
  return {
    chart,
    stop: () => {
      observer?.disconnect();
      chart.dispose();
    },
  };
}
