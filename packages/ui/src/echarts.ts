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
  chart.setOption(option, { notMerge: true });
  const observer =
    element && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => chart.resize()) : undefined;
  if (element) observer?.observe(element);
  return {
    chart,
    stop: () => {
      observer?.disconnect();
      chart.dispose();
    },
  };
}
