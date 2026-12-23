import { readFileSync } from "node:fs";
import { cartesianOption, chartColours } from "@tansuhq/ui";
import { ROLES } from "@tansuhq/ui/spec";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Answer } from "../src/answer.ts";
import { thin } from "../src/lines.ts";
import { type Strings, translator } from "../src/pages/ask.ts";
import { assetsChart, runwayChart, sourcesChart, trajectoryChart } from "../src/pages/charts.ts";
import { amountScale, Controls } from "../src/pages/controls.tsx";
import IndependencePage from "../src/pages/independence.tsx";
import { addMonths, monthsBetween } from "../src/pages/months.ts";
import { readRoot, watchRoot } from "../src/pages/root.ts";
import { display, Page, Simulator } from "../src/pages/simulator.tsx";
import { account, ask, DATES, household, type Invented, RULES } from "./helpers.ts";

const en = JSON.parse(readFileSync(new URL("../locales/en.json", import.meta.url), "utf8")) as Strings;
const t = translator({ fi: [en], test: [{ assumption: "Years counted" }] });
const colours = chartColours(() => "black", ROLES);

const answer = (config: Record<string, unknown> = DATES, invented: Invented = {}, rules: object = RULES) =>
  ask<Answer>(config, { ...household(invented), ...rules });
const render = (result: Answer, more: { failed?: boolean; changes?: Record<string, string> } = {}) =>
  renderToStaticMarkup(
    <Simulator
      answer={result}
      failed={more.failed ?? false}
      changes={more.changes ?? {}}
      onChange={() => {}}
      colours={colours}
      {...display(result, "en", t)}
    />,
  );

describe("the simulator's page", () => {
  it("shows the figures, four charts and the turning points", async () => {
    const html = render(await answer());
    for (const text of ["33.3%", "Your assets last until", "Dec 2030", "Jan 2040", "Years counted"])
      expect(html).toContain(text);
    expect(html.match(/role="img"/g)).toHaveLength(4);
    expect(html).not.toContain('role="alert"');
    expect(html).not.toMatch(/(page|kpi|settings|events|series|missing|warnings)\.\w/);
  });

  it("writes another plugin's figures in the user's notation, and its words as they are", async () => {
    const result = await answer();
    const { show } = display({ ...result, instance: { ...result.instance, numberLocale: "it-IT" } }, "it", t);
    expect(["5.445%", "30.5", "42", "-0.5%", "since 2024"].map(show.figure)).toEqual([
      "5,445%",
      "30,5",
      "42",
      "-0,5%",
      "since 2024",
    ]);
  });

  it("says what is missing where no spending is marked fixed", async () => {
    const result = await answer();
    expect(render({ ...result, withoutIncome: null })).toContain("No spending is marked as fixed.");
  });

  it("names what stops the simulation, and keeps the figures that do without it", async () => {
    const html = render(await answer({}));
    expect(html).toContain("Last month of work: missing.");
    expect(html).toContain("Choose");
    expect(html).toContain("33.3%");
    expect(html.match(/role="img"/g)).toHaveLength(2);
  });

  it("shows no figure at all on an instance without data", async () => {
    const html = render(await answer(DATES, { expenses: [], income: [], accounts: [] }));
    expect(html).toContain("Expenses: missing.");
    expect(html).toContain("Accounts or investments: missing.");
    expect(html).not.toContain('role="img"');
  });

  it("says which rules it does without: one line for a missing country pack, or each one", async () => {
    const none = render(await answer(DATES, {}, {}));
    expect(none).toContain("No plugin gives the rules of your country");
    const { "income-tax@1": _, ...rest } = RULES as Record<string, unknown>;
    expect(render(await answer(DATES, {}, rest))).toContain("No income tax on the state pension");
    const accounts = [account("a", "investments", 9_000_000), account("b", "pension", 1_000)];
    const warned = render(await answer(DATES, { accounts }));
    expect(warned).toContain("What you paid for some investments is not recorded");
    expect(warned).toContain("The month you joined the pension fund");
  });

  it("keeps the last answer in view when a new one fails", async () => {
    const html = render(await answer(), { failed: true });
    expect(html).toContain("The simulation did not answer");
    expect(html).toContain("33.3%");
  });

  it("shows a slider where the user left it, before the answer comes", async () => {
    const changes = { withdrawalRate: "0.035", workEnds: "2033-04", redemption: "true" };
    const html = render(await answer(), { changes });
    expect(html).toContain('aria-valuetext="3.5%"');
    expect(html).toContain('aria-valuetext="Apr 2033"');
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
    expect(render(await answer())).toMatch(/<button[^>]*disabled=""/);
  });
});

/** Every element of a tree, its function components called: enough for components without hooks. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  const { type, props } = node;
  if (typeof type === "function") return elements((type as (props: unknown) => ReactNode)(props));
  return [node, ...elements(props.children as ReactNode)];
}

describe("the page around it", () => {
  it("shows no keys while its words are on their way", () => {
    expect(renderToStaticMarkup(<IndependencePage />)).toMatch(/^<div aria-busy="true"/);
  });

  it("says it is computing, or that it could not, and then shows the answer", async () => {
    const page = (result: Answer | null, failed: boolean) =>
      renderToStaticMarkup(
        <Page
          answer={result}
          failed={failed}
          changes={{}}
          onChange={() => {}}
          root={{ colours, language: "en" }}
          strings={{ fi: [en] }}
        />,
      );
    expect(page(null, false)).toContain("Computing…");
    expect(page(null, true)).toContain("The simulation did not answer");
    expect(page(await answer(), false)).toContain("33.3%");
  });

  it("follows the theme and the language of the document", () => {
    const root = { lang: "it" } as HTMLElement;
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (name: string) => `value of ${name}` }));
    let change = () => {};
    const disconnect = vi.fn();
    class Observer {
      constructor(callback: () => void) {
        change = callback;
      }
      observe = vi.fn();
      disconnect = disconnect;
    }
    const seen: string[] = [];
    const report = ({ language, colours: { roles } }: ReturnType<typeof readRoot>) => seen.push(language, roles.ink);
    const stop = watchRoot(report, root, Observer as unknown as typeof MutationObserver);
    change();
    expect(seen).toEqual(["it", "value of --color-ink"]);
    stop();
    expect(disconnect).toHaveBeenCalled();
    vi.unstubAllGlobals();
    expect(readRoot().language).toBe("en");
  });
});

describe("the controls", () => {
  it("each write one parameter, beside what was moved before", async () => {
    const { parameters } = await answer({ ...DATES, monthlySavings: -20_000 });
    const onChange = vi.fn();
    const { show } = display(await answer(), "en", t);
    const props = { parameters, now: "2030-01", exponent: 2, changes: { inflation: "0.01" }, show, onChange };
    const inputs = elements(<Controls {...props} />).filter(({ type }) => type === "input");
    const move = (name: string, currentTarget: object) => {
      for (const { props: input } of inputs)
        if (input.id === `fi-${name}`) (input.onChange as (event: unknown) => void)({ currentTarget });
      return onChange.mock.lastCall?.[0];
    };
    expect(inputs).toHaveLength(13);
    expect(move("workEnds", { value: "24" })).toEqual({ inflation: "0.01", workEnds: "2032-01" });
    expect(move("withdrawalRate", { value: "0.05" })).toEqual({ inflation: "0.01", withdrawalRate: "0.05" });
    expect(move("redemption", { checked: true })).toEqual({ inflation: "0.01", redemption: "true" });
    // Only savings that are already negative can go below zero.
    expect(inputs.find(({ props: { id } }) => id === "fi-monthlySavings")?.props.min).toBe(-200_000);
  });

  it("cover twice an amount, in round steps of the currency", () => {
    expect(amountScale(0, 2)).toEqual({ step: 1_000, bound: 200_000 });
    expect(amountScale(260_000, 2)).toEqual({ step: 1_000, bound: 550_000 });
    expect(amountScale(-3_000, 0)).toEqual({ step: 10, bound: 6_000 });
  });

  it("count months across years", () => {
    expect([addMonths("2029-12", 1), addMonths("2030-01", 23)]).toEqual(["2030-01", "2031-12"]);
    expect(monthsBetween("2029-11", "2031-01")).toBe(14);
  });
});

describe("the charts", () => {
  it("draw through the shell's wrapper, with a value for every point", async () => {
    const { simulation, trajectory, runway } = await answer();
    if (!simulation || !trajectory || !runway) throw new Error("no figures");
    const { format } = display(await answer(), "en", t);
    for (const { chart, data } of [
      assetsChart(simulation),
      sourcesChart(simulation),
      trajectoryChart(trajectory),
      runwayChart(runway),
    ]) {
      expect(chart.series.map(({ key }) => key).sort()).toEqual(data.series.map(({ key }) => key).sort());
      for (const { values } of data.series) expect(values).toHaveLength(data.x.length);
      expect(cartesianOption(chart, data, colours, format, { series: t, trend: t })).toHaveProperty("series");
    }
  });

  it("add up each year without work", async () => {
    const { simulation } = await answer({ ...DATES, expenseGrowth: 0 });
    const { data } = sourcesChart(simulation as NonNullable<typeof simulation>);
    expect(data.x[0]).toBe("2031");
    expect(data.series.find(({ key }) => key === "spent")?.values[0]).toBe(1_200_000);
  });

  it("join the actual line and the projected one in one month", async () => {
    const { trajectory } = await answer();
    const { x, series } = trajectoryChart(trajectory as NonNullable<typeof trajectory>).data;
    const [actual, projected] = series.map(({ values }) => values);
    const both = x.filter((_, i) => actual?.[i] !== null && projected?.[i] !== null);
    expect(both).toEqual(["2030-01"]);
  });

  it("thin long series and keep both ends", () => {
    const rows = thin(Array.from({ length: 1_000 }, (_, i) => i));
    expect([rows[0], rows.at(-1)]).toEqual([0, 999]);
    expect(rows.length).toBeLessThanOrEqual(401);
    expect(thin([1, 2, 3])).toEqual([1, 2, 3]);
  });
});
