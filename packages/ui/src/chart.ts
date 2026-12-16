import { type FormatOptions, formatValue } from "./format.ts";
import type { CartesianChart, ChartData, Role } from "./spec.ts";

// Option builders for the one ECharts wrapper (ADR 0024, rule 25): a chart
// spec and its data become a plain ECharts option. Colours are the active
// theme's, resolved from roles by the caller; text is translated by the
// caller; numbers go through formatValue. Whatever the spec says: no
// animation, no hover emphasis, tooltips drawn as text, never HTML.

/** Concrete colours for the active theme: the roles, and what axes, grid and tooltip use. */
export type ChartColours = {
  roles: Readonly<Record<Role, string>>;
  text: string;
  axis: string;
  grid: string;
  tooltip: string;
  /** The UI font, for labels, legend and tooltip. */
  font: string;
  areaOpacity: number;
};

/** CSS custom properties a theme declares for each chart colour. */
export const CHART_TOKENS = {
  text: "--color-text-muted",
  axis: "--color-text-muted",
  grid: "--color-border-subtle",
  tooltip: "--color-surface-raised",
  font: "--font-sans",
} as const;

/** The theme's chart colours, read through `read` (a custom property's value: getComputedStyle in a browser). */
export function chartColours(read: (property: string) => string, roles: readonly Role[], areaOpacity = 0.25) {
  const value = (property: string) => read(property).trim();
  return {
    roles: Object.fromEntries(roles.map((role) => [role, value(`--color-${role}`)])) as Record<Role, string>,
    text: value(CHART_TOKENS.text),
    axis: value(CHART_TOKENS.axis),
    grid: value(CHART_TOKENS.grid),
    tooltip: value(CHART_TOKENS.tooltip),
    font: value(CHART_TOKENS.font),
    areaOpacity,
  } satisfies ChartColours;
}

/**
 * The least-squares line through the non-null values, at each x, or null
 * with fewer than two points.
 */
export function trendLine(values: readonly (number | null)[]): number[] | null {
  const points = values.flatMap((value, index) => (value === null ? [] : [[index, value] as const]));
  if (points.length < 2) return null;
  const n = points.length;
  const meanX = points.reduce((sum, [x]) => sum + x, 0) / n;
  const meanY = points.reduce((sum, [, y]) => sum + y, 0) / n;
  const sxx = points.reduce((sum, [x]) => sum + (x - meanX) ** 2, 0);
  const sxy = points.reduce((sum, [x, y]) => sum + (x - meanX) * (y - meanY), 0);
  const slope = sxy / sxx;
  return values.map((_, x) => meanY + slope * (x - meanX));
}

type Labels = {
  /** A series' label from its i18n key. */
  series: (key: string) => string;
  /** The name of the trend line of a series, from that series' translated label. */
  trend: (series: string) => string;
};

/** A plain ECharts option for a line, bar or area chart. */
export function cartesianOption(
  chart: CartesianChart,
  data: ChartData,
  colours: ChartColours,
  format: FormatOptions,
  labels: Labels,
): Record<string, unknown> {
  const valuesOf = new Map(data.series.map((series) => [series.key, series.values]));
  const axisFormat = (axis: CartesianChart["y"]) => {
    const options = { ...format, ...(axis.decimals === undefined ? {} : { decimals: axis.decimals }) };
    return (value: unknown) => (typeof value === "number" ? formatValue(axis.format, value, options) : "");
  };
  const left = axisFormat(chart.y);
  const right = chart.y2 ? axisFormat(chart.y2) : left;
  const xFormat = chart.x?.format;
  const xLabel = (value: unknown) => {
    if (!xFormat) return String(value);
    try {
      return formatValue(xFormat, value, format);
    } catch {
      return String(value);
    }
  };
  const axisStyle = {
    axisLine: { lineStyle: { color: colours.axis } },
    axisTick: { lineStyle: { color: colours.axis } },
    axisLabel: { color: colours.text },
    splitLine: { lineStyle: { color: colours.grid } },
  };
  const series = chart.series.map((item) => {
    const kind = item.kind ?? (chart.kind === "bar" ? "bar" : "line");
    const colour = colours.roles[item.role];
    return {
      type: kind,
      name: labels.series(item.label),
      data: valuesOf.get(item.key) ?? data.x.map(() => null),
      color: colour,
      yAxisIndex: item.axis === "right" ? 1 : 0,
      emphasis: { disabled: true },
      ...(item.stack ? { stack: item.stack } : {}),
      ...(kind === "line"
        ? {
            showSymbol: false,
            connectNulls: false,
            lineStyle: { color: colour, width: 2, type: item.dashed ? "dashed" : "solid" },
            ...(chart.kind === "area" && !item.kind
              ? { areaStyle: { color: colour, opacity: colours.areaOpacity } }
              : {}),
          }
        : {}),
      tooltip: { valueFormatter: item.axis === "right" ? right : left },
    };
  });
  const trendOf = chart.series.find((item) => item.key === chart.trend);
  const trend = trendOf ? trendLine(valuesOf.get(trendOf.key) ?? []) : null;
  if (trendOf && trend) {
    series.push({
      type: "line",
      name: labels.trend(labels.series(trendOf.label)),
      data: trend,
      color: colours.roles[trendOf.role],
      yAxisIndex: trendOf.axis === "right" ? 1 : 0,
      emphasis: { disabled: true },
      showSymbol: false,
      connectNulls: false,
      lineStyle: { color: colours.roles[trendOf.role], width: 1, type: "dotted" },
      tooltip: { valueFormatter: trendOf.axis === "right" ? right : left },
    });
  }
  const yAxis: Record<string, unknown>[] = [
    { type: "value", ...axisStyle, axisLabel: { color: colours.text, formatter: left } },
  ];
  // The right axis draws no grid of its own: two grids at different steps read as noise.
  if (chart.y2)
    yAxis.push({
      type: "value",
      ...axisStyle,
      axisLabel: { color: colours.text, formatter: right },
      splitLine: { show: false },
    });
  return {
    animation: false,
    textStyle: { color: colours.text, ...(colours.font ? { fontFamily: colours.font } : {}) },
    grid: { left: 8, right: 8, top: series.length > 1 ? 32 : 8, bottom: 8, containLabel: true },
    legend: { show: series.length > 1, top: 0, left: 0, textStyle: { color: colours.text }, selectedMode: false },
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      backgroundColor: colours.tooltip,
      borderColor: colours.axis,
      textStyle: { color: colours.text },
    },
    xAxis: {
      type: "category",
      data: data.x,
      ...axisStyle,
      splitLine: { show: false },
      axisLabel: { color: colours.text, formatter: xLabel },
    },
    yAxis,
    series,
  };
}
