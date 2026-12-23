import { type FormatOptions, formatValue } from "./format.ts";
import type {
  CartesianChart,
  CartesianData,
  Chart,
  ChartData,
  ItemRole,
  PieChart,
  PieData,
  Role,
  SankeyChart,
  SankeyData,
  TreemapChart,
  TreemapData,
} from "./spec.ts";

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

/** Up to this many names each get their label on the x axis. */
const MAX_NAMES = 30;
const isName = (x: unknown) => typeof x === "string" && !/^[\d-]+$/.test(x);

/** A plain ECharts option for a line, bar or area chart. */
export function cartesianOption(
  chart: CartesianChart,
  data: CartesianData,
  colours: ChartColours,
  format: FormatOptions,
  labels: Labels,
): Record<string, unknown> {
  const valuesOf = new Map(data.series.map((series) => [series.key, series.values]));
  const axisFormat = (axis: CartesianChart["y"]) => {
    const options = { ...format, ...(axis.decimals === undefined ? {} : { decimals: axis.decimals }) };
    // Money is a whole number of minor units, and a trend line passes between them.
    const whole = axis.format.startsWith("money") ? Math.round : (value: number) => value;
    return (value: unknown) => (typeof value === "number" ? formatValue(axis.format, whole(value), options) : "");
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
  // Every name shows, slanted and cut to fit; of a run of dates, some are enough.
  const slanted = !xFormat && data.x.length > 3 && data.x.length <= MAX_NAMES && data.x.some(isName);
  const nameLabels = slanted ? { interval: 0, rotate: 45, width: 80, overflow: "truncate" } : {};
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
    // One row, with arrows when it is too long: a second row would cover the axis.
    legend: {
      type: "scroll",
      show: series.length > 1,
      top: 0,
      left: 0,
      textStyle: { color: colours.text },
      pageTextStyle: { color: colours.text },
      pageIconColor: colours.text,
      pageIconInactiveColor: colours.axis,
      selectedMode: false,
    },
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
      axisLabel: { color: colours.text, formatter: xLabel, ...nameLabels },
    },
    yAxis,
    series,
  };
}

/** How many identity hues a theme has: past them, items share `neutral` (docs/theming.md). */
export const IDENTITY_COUNT = 9;

/**
 * The role an item takes. With `identity`, its creation `order` picks the
 * hue (order 1 is `id-1`), so colours never depend on the data's order or
 * on which items are shown; no order, or one past nine, is `neutral`.
 */
export function itemRole(role: ItemRole, order: number | undefined): Role {
  if (role !== "identity") return role;
  return order !== undefined && Number.isInteger(order) && order >= 1 && order <= IDENTITY_COUNT
    ? (`id-${order}` as Role)
    : "neutral";
}

const valueFormatter = (
  chart: { format: PieChart["format"]; decimals?: number | undefined },
  format: FormatOptions,
) => {
  const options = { ...format, ...(chart.decimals === undefined ? {} : { decimals: chart.decimals }) };
  return (value: unknown) => (typeof value === "number" ? formatValue(chart.format, value, options) : "");
};

const itemBase = (colours: ChartColours) => ({
  animation: false,
  textStyle: { color: colours.text, ...(colours.font ? { fontFamily: colours.font } : {}) },
  tooltip: {
    trigger: "item",
    renderMode: "richText",
    backgroundColor: colours.tooltip,
    borderColor: colours.axis,
    textStyle: { color: colours.text },
  },
});

/**
 * How a pie lays out one label, called again on every resize. In a narrow
 * chart ECharts truncates a label to nothing and still draws its leader
 * line: an empty label takes its line with it. The tooltip names every slice.
 */
export const pieLabelLayout = ({ labelRect }: { labelRect: { width: number } }) => ({
  hideOverlap: true,
  ...(labelRect.width > 0 ? {} : { labelLinePoints: [] }),
});

/** A plain ECharts option for a pie or donut: largest slice first, labels as text. */
export function pieOption(chart: PieChart, data: PieData, colours: ChartColours, format: FormatOptions) {
  const formatter = valueFormatter(chart, format);
  return {
    ...itemBase(colours),
    series: [
      {
        type: "pie",
        // The radius and the short leader lines leave labels room beside the pie on a phone.
        radius: chart.donut ? ["43%", "65%"] : [0, "65%"],
        avoidLabelOverlap: true,
        labelLayout: pieLabelLayout,
        label: { color: colours.text, formatter: "{b}" },
        labelLine: { length: 10, length2: 10, lineStyle: { color: colours.axis } },
        itemStyle: { borderColor: colours.tooltip, borderWidth: 1 },
        tooltip: { valueFormatter: formatter },
        data: data.items.map((item) => ({
          name: item.label,
          value: item.value,
          itemStyle: { color: colours.roles[itemRole(chart.role, item.order)] },
        })),
      },
    ],
  };
}

/** A plain ECharts option for a treemap: children take their parent's colour; no zoom, no drill-down. */
export function treemapOption(chart: TreemapChart, data: TreemapData, colours: ChartColours, format: FormatOptions) {
  const formatter = valueFormatter(chart, format);
  return {
    ...itemBase(colours),
    series: [
      {
        type: "treemap",
        roam: false,
        nodeClick: false,
        breadcrumb: { show: false },
        emphasis: { disabled: true },
        label: { color: colours.tooltip, formatter: "{b}" },
        itemStyle: { borderColor: colours.tooltip, borderWidth: 1, gapWidth: 1 },
        // Parents a little apart, so their children read as groups.
        levels: [{ itemStyle: { gapWidth: 3, borderWidth: 0 } }, { itemStyle: { gapWidth: 1 } }],
        tooltip: { valueFormatter: formatter },
        data: data.items.map((item) => {
          const colour = colours.roles[itemRole(chart.role, item.order)];
          return {
            name: item.label,
            value: item.value,
            itemStyle: { color: colour },
            ...(item.children?.length
              ? {
                  children: item.children.map((child) => ({
                    name: child.label,
                    value: child.value,
                    itemStyle: { color: colour },
                  })),
                }
              : {}),
          };
        }),
      },
    ],
  };
}

/** The room right of a sankey's last nodes, for their names; a longer one is cut, and the tooltip has it whole. */
const SANKEY_LABEL = 130;

/** A plain ECharts option for a sankey: nodes coloured by role, links in their source's colour, faded. */
export function sankeyOption(chart: SankeyChart, data: SankeyData, colours: ChartColours, format: FormatOptions) {
  const formatter = valueFormatter(chart, format);
  // ECharts names sankey nodes by `name`: keys stay the identity, labels are shown.
  const labelOf = new Map(data.nodes.map((node) => [node.key, node.label]));
  return {
    ...itemBase(colours),
    series: [
      {
        type: "sankey",
        draggable: false,
        nodeAlign: "justify",
        left: 0,
        right: SANKEY_LABEL + 10,
        // A line of text between small nodes, less when there are so many that the gaps would fill the chart.
        nodeGap: Math.min(12, 200 / Math.max(1, data.nodes.length)),
        label: {
          color: colours.text,
          width: SANKEY_LABEL,
          overflow: "truncate",
          formatter: (params: { name: string }) => labelOf.get(params.name) ?? "",
        },
        labelLayout: { hideOverlap: true },
        lineStyle: { color: "source", opacity: colours.areaOpacity },
        tooltip: {
          valueFormatter: formatter,
          formatter: (params: {
            dataType?: string;
            name: string;
            value: unknown;
            data: { source?: string; target?: string };
          }) =>
            params.dataType === "edge"
              ? `${labelOf.get(params.data.source ?? "") ?? ""} → ${labelOf.get(params.data.target ?? "") ?? ""}: ${formatter(params.value)}`
              : `${labelOf.get(params.name) ?? ""}: ${formatter(params.value)}`,
        },
        data: data.nodes.map((node) => ({
          name: node.key,
          itemStyle: { color: colours.roles[itemRole(chart.role, node.order)], borderColor: colours.tooltip },
        })),
        links: data.links.map((link) => ({ source: link.source, target: link.target, value: link.value })),
      },
    ],
  };
}

/** The option for any chart kind; `data` has passed the kind's response schema (`chartDataSchema`). */
export function chartOption(
  chart: Chart,
  data: ChartData,
  colours: ChartColours,
  format: FormatOptions,
  labels: Labels,
): Record<string, unknown> {
  switch (chart.kind) {
    case "pie":
      return pieOption(chart, data as PieData, colours, format);
    case "treemap":
      return treemapOption(chart, data as TreemapData, colours, format);
    case "sankey":
      return sankeyOption(chart, data as SankeyData, colours, format);
    default:
      return cartesianOption(chart, data as CartesianData, colours, format, labels);
  }
}

/** A chart as rows of text, for whoever cannot see it. */
export type ChartTable = { head: string[]; rows: string[][] };

type Named = { name?: string; value?: unknown; children?: Named[] };
type Series = {
  type?: string;
  name?: string;
  data?: unknown[];
  links?: { source: string; target: string; value: number }[];
  tooltip?: { valueFormatter?: (value: unknown) => string; formatter?: (params: unknown) => string };
};

/**
 * The words and numbers of an option built in this file, the ones its
 * labels and tooltip would show: a row per point of the x axis, per slice,
 * or per link between two nodes.
 */
export function chartTable(option: Record<string, unknown>): ChartTable {
  const series = (option.series ?? []) as Series[];
  const axis = option.xAxis as { data: unknown[]; axisLabel: { formatter: (value: unknown) => string } } | undefined;
  const text = (item: Series, value: unknown) => item.tooltip?.valueFormatter?.(value) ?? "";
  if (axis)
    return {
      head: ["", ...series.map((item) => item.name ?? "")],
      rows: axis.data.map((x, index) => [
        axis.axisLabel.formatter(x),
        ...series.map((item) => text(item, item.data?.[index])),
      ]),
    };
  return {
    head: [],
    rows: series.flatMap((item) => {
      if (item.links)
        return item.links.map((link) => [
          item.tooltip?.formatter?.({ dataType: "edge", data: link, value: link.value }) ?? "",
        ]);
      const rowsOf = ({ name = "", value, children = [] }: Named, parent = ""): string[][] => [
        [parent ? `${parent}, ${name}` : name, text(item, value)],
        ...children.flatMap((child) => rowsOf(child, name)),
      ];
      return ((item.data ?? []) as Named[]).flatMap((slice) => rowsOf(slice));
    }),
  };
}
