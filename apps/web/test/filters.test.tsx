import type { PageFilter } from "@tansuhq/ui/spec";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { FiltersView, monthEvents } from "../src/blocks/Filters.tsx";
import { currentDay, currentMonth, readFilters, withFilter } from "../src/blocks/filter-logic.ts";
import { createI18n } from "../src/i18n.ts";

const period: PageFilter = { id: "period", input: "month-range", default: { last: 12 } };
const open: PageFilter = { id: "period", input: "month-range" };
const nature: PageFilter = {
  id: "nature",
  input: "select",
  label: "ledger:nature",
  options: [
    { value: "fixed", label: "ledger:fixed" },
    { value: "flexible", label: "ledger:flexible" },
  ],
};
const category: PageFilter = {
  id: "category",
  input: "select",
  label: "ledger:category",
  options: { path: "options" },
};
const NOW = "2030-03";

describe("currentMonth", () => {
  it("is the month in the instance's time zone", () => {
    const now = new Date("2030-02-28T23:30:00Z");
    expect(currentMonth(now, "UTC")).toBe("2030-02");
    expect(currentMonth(now, "Europe/Rome")).toBe("2030-03");
  });
});

describe("currentDay", () => {
  it("is the day in the instance's time zone", () => {
    const now = new Date("2030-02-28T23:30:00Z");
    expect(currentDay(now, "UTC")).toBe("2030-02-28");
    expect(currentDay(now, "Europe/Rome")).toBe("2030-03-01");
  });
});

describe("readFilters", () => {
  it("starts from the defaults, the current month included", () => {
    expect(readFilters([period, nature], "", NOW)).toEqual({ "period.from": "2029-04", "period.to": "2030-03" });
    expect(readFilters([open], "", NOW)).toEqual({});
    expect(readFilters([{ ...nature, default: "fixed" }], "", NOW)).toEqual({ "nature.value": "fixed" });
  });

  it("reads the query string, where an empty value is no filter", () => {
    expect(readFilters([period], "?period.from=2030-01&period.to=2030-02", NOW)).toEqual({
      "period.from": "2030-01",
      "period.to": "2030-02",
    });
    expect(readFilters([period], "?period.from=&period.to=", NOW)).toEqual({});
    expect(readFilters([{ ...nature, default: "fixed" }], "?nature.value=", NOW)).toEqual({});
    expect(readFilters([category], "?category.value=7", NOW)).toEqual({ "category.value": "7" });
  });

  it("falls back to the default on a value that does not read", () => {
    const start = { "period.from": "2029-04", "period.to": "2030-03" };
    for (const search of ["?period.from=2030-13", "?period.from=0000-01", "?period.from=soon", "?period.from=2030-05"])
      expect(readFilters([period], search, NOW), search).toEqual(start);
    expect(readFilters([nature], "?nature.value=odd", NOW)).toEqual({});
    expect(readFilters([category], `?category.value=${"x".repeat(300)}`, NOW)).toEqual({});
  });
});

describe("withFilter", () => {
  const after = (search: string, ref: string, value: string, filters = [period, category]) =>
    readFilters(filters, withFilter(filters, search, NOW, ref, value), NOW);

  it("writes the whole range, and leaves the other params", () => {
    expect(withFilter([period], "?tab=a", NOW, "period.from", "2030-01")).toBe(
      "?tab=a&period.from=2030-01&period.to=2030-03",
    );
    expect(after("?period.from=2030-01&period.to=2030-02", "category.value", "3")).toEqual({
      "period.from": "2030-01",
      "period.to": "2030-02",
      "category.value": "3",
    });
  });

  it("moves the other end of a range that the new one passes", () => {
    expect(after("?period.from=2030-01&period.to=2030-02", "period.from", "2030-04")).toEqual({
      "period.from": "2030-04",
      "period.to": "2030-04",
    });
    expect(after("?period.from=2030-01&period.to=2030-02", "period.to", "2029-12")).toEqual({
      "period.from": "2029-12",
      "period.to": "2029-12",
    });
  });

  it("clears a filter instead of going back to its default", () => {
    expect(after("", "period.from", "")).toEqual({ "period.to": "2030-03" });
    expect(after("?category.value=3", "category.value", "", [category])).toEqual({});
  });
});

describe("monthEvents", () => {
  const run = (draft: string | null) => {
    const drafts: (string | null)[] = [];
    const commits: string[] = [];
    const events = monthEvents(
      draft,
      (text) => drafts.push(text),
      (value) => commits.push(value),
    );
    return { events, drafts, commits };
  };

  it("applies a whole month at once and keeps anything else as a draft", () => {
    const { events, drafts, commits } = run(null);
    for (const text of ["2030-0", "0203-01", "2030-01"]) events.onChange(text);
    expect(drafts).toEqual(["2030-0", "0203-01", null]);
    expect(commits).toEqual(["2030-01"]);
  });

  it("on leaving, clears the end the user emptied and drops an unfinished one", () => {
    const emptied = run("");
    emptied.events.onBlur();
    expect(emptied.commits).toEqual([""]);
    const unfinished = run("2030-0");
    unfinished.events.onBlur();
    expect([unfinished.drafts, unfinished.commits]).toEqual([[null], []]);
  });
});

describe("FiltersView", () => {
  async function render(language: "en" | "it" = "en") {
    const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
    i18n.addResourceBundle(language, "ledger", { nature: "Nature", fixed: "Fixed", category: "Category" });
    return renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <FiltersView
          filters={[period, nature, category]}
          values={{ "period.from": "2030-01", "nature.value": "fixed" }}
          options={{
            nature: [{ value: "fixed", label: "ledger:fixed", translate: true }],
            category: [{ value: 3, label: "Groceries", translate: false }],
          }}
          onChange={() => {}}
        />
      </I18nextProvider>,
    );
  }

  it("labels every control, in a search landmark", async () => {
    const html = await render();
    expect(html).toMatch(/^<search/);
    expect(html).toMatch(/<legend[^>]*>Period<\/legend>/);
    const ids = [...html.matchAll(/<(?:input|select)[^>]* id="([^"]*)"|<(?:input|select) id="([^"]*)"/g)].map(
      (match) => match[1] ?? match[2],
    );
    const labels = [...html.matchAll(/<label for="([^"]*)"/g)].map((match) => match[1]);
    expect(ids).toHaveLength(4);
    expect(labels).toEqual(ids);
  });

  it("shows the values and the choices, with a way back to all", async () => {
    const html = await render();
    expect(html).toContain('value="2030-01"');
    expect(html).toMatch(/<option value="">All<\/option><option value="fixed" selected="">Fixed<\/option>/);
    expect(html).toMatch(/<option value="" selected="">All<\/option><option value="3">Groceries<\/option>/);
    expect(await render("it")).toContain("Periodo");
  });
});
