import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type ChartColours, cartesianOption, chartColours, trendLine } from "../src/chart.ts";
import { Chart, mountChart } from "../src/chart-entry.ts";
import { type CartesianChart, type ChartData, ROLES } from "../src/spec.ts";

const colours: ChartColours = {
  roles: Object.fromEntries(ROLES.map((role, index) => [role, `rgb(${index}, 0, 0)`])) as ChartColours["roles"],
  text: "rgb(1, 1, 1)",
  axis: "rgb(2, 2, 2)",
  grid: "rgb(3, 3, 3)",
  tooltip: "rgb(4, 4, 4)",
  font: "Inter, sans-serif",
  areaOpacity: 0.25,
};
const format = { numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en" };
const labels = { series: (key: string) => `[${key}]`, trend: (series: string) => `trend of ${series}` };

const chart: CartesianChart = {
  kind: "bar",
  x: { format: "month" },
  y: { format: "money-compact" },
  series: [
    { key: "fixed", label: "ledger:fixed", role: "ink", stack: "total" },
    { key: "flexible", label: "ledger:flexible", role: "neutral", stack: "total" },
    { key: "lastYear", label: "ledger:lastYear", role: "id-2", kind: "line", dashed: true },
  ],
  trend: "fixed",
};
const data: ChartData = {
  x: ["2026-01", "2026-02", "2026-03"],
  series: [
    { key: "fixed", values: [100000, 200000, 300000] },
    { key: "flexible", values: [50000, null, 70000] },
  ],
};

type Series = { type: string; name: string; data: unknown[]; color: string; [key: string]: unknown };
const option = (c: CartesianChart = chart, d: ChartData = data) =>
  cartesianOption(c, d, colours, format, labels) as { series: Series[]; [key: string]: unknown };

describe("cartesianOption", () => {
  it("never animates, never emphasises, and draws tooltips as text", () => {
    const built = option();
    expect(built.animation).toBe(false);
    expect(built.textStyle).toEqual({ color: "rgb(1, 1, 1)", fontFamily: "Inter, sans-serif" });
    expect(cartesianOption(chart, data, { ...colours, font: "" }, format, labels).textStyle).toEqual({
      color: "rgb(1, 1, 1)",
    });
    for (const series of built.series) expect(series.emphasis).toEqual({ disabled: true });
    expect(built.tooltip).toMatchObject({ trigger: "axis", renderMode: "richText", backgroundColor: "rgb(4, 4, 4)" });
  });

  it("turns each spec series into a series with its role's colour, label, stack and kind", () => {
    const [fixed, flexible, lastYear] = option().series;
    expect(fixed).toMatchObject({ type: "bar", name: "[ledger:fixed]", color: "rgb(3, 0, 0)", stack: "total" });
    expect(fixed?.data).toEqual([100000, 200000, 300000]);
    expect(flexible?.data).toEqual([50000, null, 70000]);
    expect(lastYear).toMatchObject({ type: "line", showSymbol: false, lineStyle: { type: "dashed" } });
    expect(lastYear?.data).toEqual([null, null, null]);
  });

  it("adds a trend line for the named series", () => {
    const trend = option().series[3];
    expect(trend).toMatchObject({ type: "line", name: "trend of [ledger:fixed]", lineStyle: { type: "dotted" } });
    expect(trend?.data).toEqual([100000, 200000, 300000]);
    const { trend: _, ...noTrend } = chart;
    expect(option(noTrend).series).toHaveLength(3);
    expect(option(chart, { x: ["a"], series: [{ key: "fixed", values: [1] }] }).series).toHaveLength(3);
  });

  it("fills an area chart's lines, but not a series that overrides its kind", () => {
    const area = option({
      kind: "area",
      y: { format: "number" },
      series: [
        { key: "fixed", label: "ledger:fixed", role: "good" },
        { key: "flexible", label: "ledger:flexible", role: "bad", kind: "bar" },
      ],
    });
    expect(area.series[0]).toMatchObject({ type: "line", areaStyle: { color: "rgb(0, 0, 0)", opacity: 0.25 } });
    expect(area.series[1]).toMatchObject({ type: "bar" });
    expect(area.series[1]).not.toHaveProperty("areaStyle");
  });

  it("formats axes and tooltips with the spec's formats, and a second axis with y2", () => {
    const built = option({
      kind: "line",
      y: { format: "money" },
      y2: { format: "percent", decimals: 0 },
      series: [
        { key: "fixed", label: "ledger:fixed", role: "ink" },
        { key: "flexible", label: "ledger:rate", role: "neutral", axis: "right" },
      ],
      trend: "flexible",
    });
    const [left, right] = built.yAxis as { axisLabel: { formatter: (value: unknown) => string } }[];
    expect(left?.axisLabel.formatter(123456)).toMatch(/^1234,56\s€$/);
    expect(right?.axisLabel.formatter(0.25)).toBe("25%");
    expect(right?.axisLabel.formatter("x")).toBe("");
    const tooltip = (series: Series | undefined) =>
      (series as Series & { tooltip: { valueFormatter: (value: unknown) => string } }).tooltip.valueFormatter;
    expect(tooltip(built.series[1])(0.5)).toBe("50%");
    expect(tooltip(built.series[2])(0.5)).toBe("50%");
    expect(built.series[1]).toMatchObject({ yAxisIndex: 1 });
    const x = (option().xAxis as { axisLabel: { formatter: (value: unknown) => string } }).axisLabel.formatter;
    expect(x("2026-03")).toBe("Mar 2026");
    expect(x("soon")).toBe("soon");
    const plain = option({ ...chart, x: {} }).xAxis as { axisLabel: { formatter: (value: unknown) => string } };
    expect(plain.axisLabel.formatter(2026)).toBe("2026");
  });

  it("shows a legend only for more than one series", () => {
    expect(option().legend).toMatchObject({ show: true, selectedMode: false });
    expect(
      option({ kind: "line", y: { format: "number" }, series: [{ key: "fixed", label: "ledger:f", role: "ink" }] })
        .legend,
    ).toMatchObject({ show: false });
  });
});

describe("trendLine", () => {
  it("fits the non-null points and spans every x", () => {
    expect(trendLine([1, null, 3])).toEqual([1, 2, 3]);
    expect(trendLine([2, 2, 2, 2])).toEqual([2, 2, 2, 2]);
    expect(trendLine([5, null])).toBeNull();
    expect(trendLine([])).toBeNull();
  });
});

describe("chartColours", () => {
  it("reads each role and the chart tokens from the theme's custom properties", () => {
    const read = (property: string) => ` ${property}-value `;
    const read2 = chartColours(read, ["good", "id-1"]);
    expect(read2).toEqual({
      roles: { good: "--color-good-value", "id-1": "--color-id-1-value" },
      text: "--color-text-muted-value",
      axis: "--color-text-muted-value",
      grid: "--color-border-subtle-value",
      tooltip: "--color-surface-raised-value",
      font: "--font-sans-value",
      areaOpacity: 0.25,
    });
  });
});

describe("mountChart", () => {
  it("draws an option as SVG text, with no script, and disposes of it", () => {
    const evil = { ...data, x: ["<script>alert(1)</script>", "b", "c"] };
    const mounted = mountChart(null, option({ ...chart, x: {} }, evil), { width: 400, height: 200 });
    const svg = mounted.chart.renderToSVGString();
    expect(svg).toMatch(/^<svg /);
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).not.toContain("<script>");
    mounted.stop();
    expect(mounted.chart.isDisposed()).toBe(true);
  });
});

describe("Chart", () => {
  it("renders a labelled image box that the effect draws into", () => {
    expect(renderToStaticMarkup(createElement(Chart, { option: {}, label: "Spending" }))).toBe(
      '<div role="img" aria-label="Spending" class="h-64 w-full"></div>',
    );
  });
});
