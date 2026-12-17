import { describe, expect, it } from "vitest";
import { chartEmpty, missingSeries, modeOf, themeColours, watchMode } from "../src/blocks/chart.ts";

describe("chartEmpty", () => {
  it("is empty with no x, or with every value missing", () => {
    expect(chartEmpty("line", { x: [], series: [] })).toBe(true);
    expect(chartEmpty("bar", { x: ["a"], series: [{ key: "s", values: [null] }] })).toBe(true);
    expect(chartEmpty("area", { x: ["a"], series: [] })).toBe(true);
    expect(chartEmpty("line", { x: ["a"], series: [{ key: "s", values: [0] }] })).toBe(false);
  });

  it("is empty with no items, or a sankey with no links", () => {
    expect(chartEmpty("pie", { items: [] })).toBe(true);
    expect(chartEmpty("treemap", { items: [{ key: "a", label: "A", value: 1 }] })).toBe(false);
    expect(chartEmpty("sankey", { nodes: [{ key: "a", label: "A" }], links: [] })).toBe(true);
    expect(
      chartEmpty("sankey", {
        nodes: [
          { key: "a", label: "A" },
          { key: "b", label: "B" },
        ],
        links: [{ source: "a", target: "b", value: 1 }],
      }),
    ).toBe(false);
  });
});

describe("missingSeries", () => {
  it("names the spec's series the data lacks", () => {
    const spec = {
      chart: {
        kind: "line" as const,
        y: { format: "number" as const },
        series: [
          { key: "a", label: "x:a", role: "ink" as const },
          { key: "b", label: "x:b", role: "neutral" as const },
        ],
      },
    };
    expect(missingSeries(spec, { x: [1], series: [{ key: "a", values: [1] }] })).toEqual(["b"]);
    expect(
      missingSeries(spec, {
        x: [1],
        series: [
          { key: "a", values: [1] },
          { key: "b", values: [2] },
        ],
      }),
    ).toEqual([]);
  });
});

describe("themeColours", () => {
  it("reads the theme on a root, and gives blanks without one", () => {
    const root = { dataset: { mode: "dark" } };
    expect(themeColours(root, (property) => (property === "--color-good" ? " green " : "x")).roles.good).toBe("green");
    expect(themeColours(null, () => "x").roles.good).toBe("");
    expect(themeColours(root).text).toBe("");
  });
});

describe("modeOf", () => {
  it("is the root's data-mode and data-theme, blank when missing", () => {
    expect(modeOf({ dataset: { mode: "dark" } })).toBe("dark/");
    expect(modeOf({ dataset: { mode: "light", theme: "harbour" } })).toBe("light/harbour");
    expect(modeOf({ dataset: {} })).toBe("/");
    expect(modeOf(null)).toBe("/");
  });
});

describe("watchMode", () => {
  it("observes data-mode and data-theme on the root, and stops", () => {
    const seen: unknown[] = [];
    class FakeObserver {
      constructor(readonly callback: () => void) {
        seen.push("created");
      }
      observe(target: unknown, options: unknown) {
        seen.push(target, options);
        this.callback();
      }
      disconnect() {
        seen.push("stopped");
      }
    }
    let heard = 0;
    const root = {} as Node;
    const stop = watchMode(root, () => heard++, FakeObserver as unknown as typeof MutationObserver);
    stop();
    expect(seen).toEqual([
      "created",
      root,
      { attributes: true, attributeFilter: ["data-mode", "data-theme"] },
      "stopped",
    ]);
    expect(heard).toBe(1);
  });

  it("does nothing without a root or an observer", () => {
    expect(() => watchMode(null, () => {})()).not.toThrow();
    expect(() => watchMode({} as Node, () => {}, undefined)()).not.toThrow();
  });
});
