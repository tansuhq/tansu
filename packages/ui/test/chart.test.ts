import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  type ChartColours,
  cartesianOption,
  chartColours,
  chartOption,
  chartTable,
  itemRole,
  pieOption,
  sankeyOption,
  treemapOption,
  trendLine,
} from "../src/chart.ts";
import { Chart, mountChart, onSize } from "../src/chart-entry.ts";
import {
  type CartesianChart,
  type CartesianData,
  type PieData,
  ROLES,
  type SankeyData,
  type TreemapData,
} from "../src/spec.ts";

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
const data: CartesianData = {
  x: ["2026-01", "2026-02", "2026-03"],
  series: [
    { key: "fixed", values: [100000, 200000, 300000] },
    { key: "flexible", values: [50000, null, 70000] },
  ],
};

type Series = { type: string; name: string; data: unknown[]; color: string; [key: string]: unknown };
const option = (c: CartesianChart = chart, d: CartesianData = data) =>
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

  it("labels every name on the x axis, slanted, but leaves dates, numbers and long lists to the chart", () => {
    const series = [{ key: "fixed", label: "ledger:f", role: "ink" as const }];
    const axisLabel = (x: (string | number)[], format?: "month") =>
      (
        cartesianOption(
          { kind: "bar", y: { format: "number" }, series, ...(format ? { x: { format } } : {}) },
          { x, series: [{ key: "fixed", values: x.map(() => 1) }] },
          colours,
          { numberLocale: "it-IT", currency: "EUR", currencyExponent: 2, language: "en" },
          { series: (key) => key, trend: (name) => name },
        ).xAxis as { axisLabel: object }
      ).axisLabel;
    expect(axisLabel(["Rent", "Food", "Fuel", "Other"])).toMatchObject({
      interval: 0,
      rotate: 45,
      overflow: "truncate",
    });
    const names = Array.from({ length: 31 }, (_, index) => `Shop ${index}`);
    for (const x of [["Rent", "Food"], [1, 2, 3, 4], ["2030-01", "2030-02", "2030-03", "2030-04"], names])
      expect(axisLabel(x), String(x[0])).not.toHaveProperty("rotate");
    expect(axisLabel(["a", "b", "c", "d"], "month")).not.toHaveProperty("rotate");
  });

  it("shows a legend only for more than one series, on one row", () => {
    expect(option().legend).toMatchObject({ type: "scroll", show: true, selectedMode: false });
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
    const html = renderToStaticMarkup(createElement(Chart, { option: {}, label: "Spending" }));
    expect(html).toContain('<div role="img" aria-label="Spending" class="h-64 w-full"></div>');
    expect(html).toContain('<div class="sr-only"><table><caption>Spending</caption><tbody></tbody></table></div>');
  });

  it("gives its numbers as a table to whoever cannot see it", () => {
    const table = chartTable(cartesianOption(chart, data, colours, format, labels));
    expect(table.head).toEqual([
      "",
      "[ledger:fixed]",
      "[ledger:flexible]",
      "[ledger:lastYear]",
      "trend of [ledger:fixed]",
    ]);
    expect(table.rows).toHaveLength(3);
    expect(table.rows[0]?.[0]).toBe("Jan 2026");
    expect(table.rows[0]).toHaveLength(5);
    // The trend passes between two cents, and still reads as money.
    const cents = { x: ["2026-01", "2026-02", "2026-03"], series: [{ key: "fixed", values: [1, 2, 2] }] };
    const drawn = cartesianOption({ ...chart, y: { format: "money" } }, cents, colours, format, labels);
    expect(chartTable(drawn).rows.map((row) => row[4]?.replace(/\s/g, " "))).toEqual(["0,01 €", "0,02 €", "0,02 €"]);
    const html = renderToStaticMarkup(
      createElement(Chart, { option: cartesianOption(chart, data, colours, format, labels), label: "Spending" }),
    );
    expect(html).toContain('<thead><tr><td></td><th scope="col">[ledger:fixed]</th>');
    expect(html).toContain('<th scope="row">Jan 2026</th>');
  });

  it("lists slices, the parts of a group after it, and what flows between two nodes", () => {
    const of = (kind: "pie" | "treemap" | "sankey", given: PieData | TreemapData | SankeyData) =>
      chartTable(chartOption({ kind, format: "number", role: "identity" }, given, colours, format, labels)).rows;
    expect(of("pie", { items: [{ key: "a", label: "Home", value: 3 }] })).toEqual([["Home", "3"]]);
    const children = [{ key: "b", label: "Rent", value: 2 }];
    expect(of("treemap", { items: [{ key: "a", label: "Home", value: 3, children }] })).toEqual([
      ["Home", "3"],
      ["Home, Rent", "2"],
    ]);
    const nodes = [
      { key: "in", label: "Salary" },
      { key: "out", label: "Home" },
    ];
    expect(of("sankey", { nodes, links: [{ source: "in", target: "out", value: 3 }] })).toEqual([["Salary → Home: 3"]]);
  });
});

describe("itemRole", () => {
  it("gives identity items the hue of their creation order, and neutral without one or past nine", () => {
    expect(itemRole("identity", 1)).toBe("id-1");
    expect(itemRole("identity", 9)).toBe("id-9");
    expect(itemRole("identity", 10)).toBe("neutral");
    expect(itemRole("identity", undefined)).toBe("neutral");
    expect(itemRole("identity", 0)).toBe("neutral");
    expect(itemRole("identity", 2.5)).toBe("neutral");
    expect(itemRole("good", 3)).toBe("good");
  });
});

type Item = { name: string; value: number; itemStyle: { color: string }; children?: Item[] };
const seriesOf = (built: { series: unknown[] }) => built.series[0] as { data: Item[]; [key: string]: unknown };

describe("pieOption", () => {
  const pie: PieData = {
    items: [
      { key: "rent", label: "Rent", value: 90000, order: 2 },
      { key: "food", label: "<b>Food</b>", value: 40000, order: 1 },
      { key: "misc", label: "Other", value: 5000 },
    ],
  };

  it("colours each slice by its order, whatever the data's order, and formats values", () => {
    const built = pieOption({ kind: "pie", role: "identity", format: "money" }, pie, colours, format);
    expect(built.animation).toBe(false);
    expect(built.tooltip).toMatchObject({ trigger: "item", renderMode: "richText" });
    const slices = seriesOf(built).data;
    expect(slices.map((slice) => [slice.name, slice.itemStyle.color])).toEqual([
      ["Rent", "rgb(6, 0, 0)"],
      ["<b>Food</b>", "rgb(5, 0, 0)"],
      ["Other", "rgb(4, 0, 0)"],
    ]);
    const reversed = pieOption(
      { kind: "pie", role: "identity", format: "money" },
      { items: [...pie.items].reverse() },
      colours,
      format,
    );
    expect(seriesOf(reversed).data.find((slice) => slice.name === "Rent")?.itemStyle.color).toBe("rgb(6, 0, 0)");
    const formatter = (seriesOf(built).tooltip as { valueFormatter: (value: unknown) => string }).valueFormatter;
    expect(formatter(90000)).toMatch(/^900,00\s€$/);
    expect(formatter("x")).toBe("");
  });

  it("makes a donut, and colours every slice alike with a fixed role", () => {
    const donut = pieOption(
      { kind: "pie", role: "bad", format: "percent", decimals: 0, donut: true },
      pie,
      colours,
      format,
    );
    expect(seriesOf(donut).radius).toEqual(["43%", "65%"]);
    expect(new Set(seriesOf(donut).data.map((slice) => slice.itemStyle.color))).toEqual(new Set(["rgb(1, 0, 0)"]));
    expect(seriesOf(pieOption({ kind: "pie", role: "ink", format: "number" }, pie, colours, format)).radius).toEqual([
      0,
      "65%",
    ]);
  });

  const drawn = (label: (index: number) => string, width: number) => {
    const items = Array.from({ length: 11 }, (_, index) => ({ key: `k${index}`, label: label(index), value: 1 }));
    const built = pieOption(
      { kind: "pie", role: "identity", format: "number", donut: true },
      { items },
      colours,
      format,
    );
    const mounted = mountChart(null, built, { width, height: 256 });
    const count = () => {
      const svg = mounted.chart.renderToSVGString();
      return {
        labels: [...svg.matchAll(/<text[^>]*>([^<]+)</g)].length,
        lines: [...svg.matchAll(/<polyline points="[^"]+"/g)].length,
      };
    };
    return { mounted, count };
  };

  it("draws no leader line without its label, at any width, also after a resize", () => {
    const { mounted, count } = drawn((index) => `Category ${index}`, 600);
    expect(count()).toEqual({ labels: 11, lines: 11 });
    for (const width of [400, 300, 200, 160, 120]) {
      mounted.chart.resize({ width, height: 256 });
      const { labels, lines } = count();
      expect(lines, `at ${width}`).toBe(labels);
    }
    expect(count().labels).toBeLessThan(11);
    mounted.chart.resize({ width: 600, height: 256 });
    expect(count()).toEqual({ labels: 11, lines: 11 });
    mounted.stop();
  });

  it("keeps every label of eleven slices on a phone", () => {
    const { mounted, count } = drawn((index) => String.fromCharCode(65 + index), 280);
    expect(count()).toEqual({ labels: 11, lines: 11 });
    mounted.stop();
  });
});

describe("treemapOption", () => {
  const tree: TreemapData = {
    items: [
      {
        key: "home",
        label: "Home",
        value: 100,
        order: 3,
        children: [
          { key: "rent", label: "Rent", value: 80 },
          { key: "power", label: "Power", value: 20 },
        ],
      },
      { key: "fun", label: "Fun", value: 30, order: 12 },
    ],
  };

  it("colours parents by order and children like their parent, without zoom or drill-down", () => {
    const built = treemapOption({ kind: "treemap", role: "identity", format: "number" }, tree, colours, format);
    const series = seriesOf(built);
    expect(series).toMatchObject({ type: "treemap", roam: false, nodeClick: false, breadcrumb: { show: false } });
    const [home, fun] = series.data;
    expect(home?.itemStyle.color).toBe("rgb(7, 0, 0)");
    expect(home?.children?.map((child) => [child.name, child.itemStyle.color])).toEqual([
      ["Rent", "rgb(7, 0, 0)"],
      ["Power", "rgb(7, 0, 0)"],
    ]);
    expect(fun?.itemStyle.color).toBe("rgb(4, 0, 0)");
    expect(fun).not.toHaveProperty("children");
    expect(series.levels).toEqual([{ itemStyle: { gapWidth: 3, borderWidth: 0 } }, { itemStyle: { gapWidth: 1 } }]);
  });
});

describe("onSize", () => {
  it("measures again before the one draw, then follows the size, and waits while there is none", () => {
    const done: string[] = [];
    let size = { width: 300, height: 0 };
    const update = onSize(
      () => size,
      () => done.push("draw"),
      () => done.push("resize"),
    );
    update();
    size = { width: 0, height: 256 };
    update();
    expect(done).toEqual([]);
    size = { width: 300, height: 256 };
    update();
    update();
    expect(done).toEqual(["resize", "draw", "resize"]);
    size = { width: 0, height: 0 };
    update();
    expect(done).toHaveLength(3);
  });

  it("lets a sankey mount without a size, which ECharts alone does not survive", () => {
    const flow = {
      nodes: [
        { key: "a", label: "A" },
        { key: "b", label: "B" },
      ],
      links: [{ source: "a", target: "b", value: 1 }],
    };
    const built = sankeyOption({ kind: "sankey", role: "neutral", format: "money" }, flow, colours, format);
    for (const size of [
      { width: 300, height: 0 },
      { width: 0, height: 0 },
      { width: 60, height: 200 },
    ])
      expect(() => mountChart(null, built, size).stop()).not.toThrow();
  });
});

describe("sankeyOption", () => {
  const flow: SankeyData = {
    nodes: [
      { key: "salary", label: "Salary", order: 1 },
      { key: "rent", label: "Rent", order: 2 },
      { key: "save", label: "Savings" },
    ],
    links: [
      { source: "salary", target: "rent", value: 90000 },
      { source: "salary", target: "save", value: 30000 },
    ],
  };

  it("keeps room for the names, and gaps that leave room for the nodes when they are many", () => {
    const series = (count: number) => {
      const nodes = Array.from({ length: count }, (_, i) => ({ key: `n${i}`, label: `N ${i}` }));
      const built = sankeyOption(
        { kind: "sankey", role: "neutral", format: "money" },
        { nodes, links: [] },
        colours,
        format,
      );
      return seriesOf(built) as unknown as { right: number; nodeGap: number; label: { width: number } };
    };
    expect(series(3).right).toBeGreaterThan(series(3).label.width);
    expect(series(3).nodeGap).toBe(12);
    for (const count of [0, 50, 200]) expect(series(count).nodeGap * count).toBeLessThanOrEqual(200);
  });

  it("names nodes by key, shows labels, colours nodes by order and links by their source", () => {
    const built = sankeyOption({ kind: "sankey", role: "identity", format: "money" }, flow, colours, format);
    const series = seriesOf(built) as unknown as {
      data: { name: string; itemStyle: { color: string } }[];
      links: unknown[];
      lineStyle: unknown;
      draggable: boolean;
      label: { formatter: (params: { name: string }) => string };
      tooltip: { formatter: (params: object) => string };
    };
    expect(series.data.map((node) => [node.name, node.itemStyle.color])).toEqual([
      ["salary", "rgb(5, 0, 0)"],
      ["rent", "rgb(6, 0, 0)"],
      ["save", "rgb(4, 0, 0)"],
    ]);
    expect(series.links).toEqual(flow.links);
    expect(series.lineStyle).toEqual({ color: "source", opacity: 0.25 });
    expect(series.draggable).toBe(false);
    expect(series.label.formatter({ name: "save" })).toBe("Savings");
    expect(series.label.formatter({ name: "gone" })).toBe("");
    expect(
      series.tooltip.formatter({
        dataType: "edge",
        name: "",
        value: 90000,
        data: { source: "salary", target: "rent" },
      }),
    ).toMatch(/^Salary → Rent: 900,00\s€$/);
    expect(series.tooltip.formatter({ dataType: "edge", name: "", value: 1, data: {} })).toMatch(/^ → : 0,01\s€$/);
    expect(series.tooltip.formatter({ dataType: "node", name: "rent", value: 90000, data: {} })).toMatch(
      /^Rent: 900,00\s€$/,
    );
    expect(series.tooltip.formatter({ name: "nobody", value: 1, data: {} })).toMatch(/^: 0,01\s€$/);
  });
});

describe("chartOption", () => {
  it("picks the builder for the chart's kind", () => {
    const types = (built: Record<string, unknown>) => (built.series as { type: string }[]).map((series) => series.type);
    expect(
      types(chartOption({ kind: "pie", role: "identity", format: "number" }, { items: [] }, colours, format, labels)),
    ).toEqual(["pie"]);
    expect(
      types(
        chartOption({ kind: "treemap", role: "identity", format: "number" }, { items: [] }, colours, format, labels),
      ),
    ).toEqual(["treemap"]);
    expect(
      types(
        chartOption(
          { kind: "sankey", role: "identity", format: "number" },
          { nodes: [], links: [] },
          colours,
          format,
          labels,
        ),
      ),
    ).toEqual(["sankey"]);
    expect(types(chartOption(chart, data, colours, format, labels))).toEqual(["bar", "bar", "line", "line"]);
  });

  it("draws every kind off-screen", () => {
    for (const built of [
      pieOption(
        { kind: "pie", role: "identity", format: "number", donut: true },
        { items: [{ key: "a", label: "A", value: 1, order: 1 }] },
        colours,
        format,
      ),
      treemapOption(
        { kind: "treemap", role: "identity", format: "number" },
        { items: [{ key: "a", label: "A", value: 1, children: [{ key: "b", label: "B", value: 1 }] }] },
        colours,
        format,
      ),
      sankeyOption(
        { kind: "sankey", role: "identity", format: "number" },
        {
          nodes: [
            { key: "a", label: "A" },
            { key: "b", label: "B" },
          ],
          links: [{ source: "a", target: "b", value: 1 }],
        },
        colours,
        format,
      ),
    ]) {
      const mounted = mountChart(null, built, { width: 300, height: 200 });
      expect(mounted.chart.renderToSVGString()).toMatch(/^<svg /);
      mounted.stop();
    }
  });
});
