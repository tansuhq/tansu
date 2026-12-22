import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;
let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
  await harness.request("/categories");
});
afterEach(() => harness.close());

const spend = (date: string, amount: number, precision: "day" | "month" = "day") =>
  harness.sql.all(
    "INSERT INTO expenses_transactions (date, precision, amount, category_id) VALUES (?, ?, ?, 3)",
    date,
    precision,
    amount,
  );
const get = async (path: string) => (await harness.request(path)).json();
const on = (day: string) => harness.clock.set(`${day}T12:00:00Z`);

describe("this month so far", () => {
  it("compares with the same days of last year", async () => {
    on("2031-05-10");
    for (const [date, amount] of [
      ["2030-05-01", 100],
      ["2030-05-10", 20],
      ["2030-05-11", 5_000],
      ["2031-05-02", 70],
      ["2031-05-10", 7],
      ["2031-05-27", 9_000],
    ] as const)
      spend(date, amount);
    expect(await get("/kpi/this-month")).toEqual({ value: 77, previous: 120 });
  });

  it("counts a row known only by its month from the first day, in both years", async () => {
    on("2031-05-01");
    spend("2030-05-01", 300, "month");
    spend("2030-05-02", 1);
    spend("2031-05-01", 400, "month");
    expect(await get("/kpi/this-month")).toEqual({ value: 400, previous: 300 });
  });

  it("compares 29 February with a whole 28-day month, and 28 with 28", async () => {
    spend("2031-02-28", 10);
    spend("2032-02-28", 1);
    spend("2032-02-29", 2);
    spend("2033-02-28", 5);
    on("2032-02-29");
    expect(await get("/kpi/this-month")).toEqual({ value: 3, previous: 10 });
    on("2033-02-28");
    expect(await get("/kpi/this-month")).toEqual({ value: 5, previous: 1 });
  });

  it("has nothing to compare with in the first year of data", async () => {
    on("2030-05-10");
    expect(await get("/kpi/this-month")).toEqual({ value: null, previous: null });
    spend("2030-04-10", 50);
    expect(await get("/kpi/this-month")).toEqual({ value: 0, previous: null });
    spend("2029-05-20", 50);
    expect(await get("/kpi/this-month")).toEqual({ value: 0, previous: null });
  });
});

describe("the last complete month", () => {
  it("compares with the same month a year before", async () => {
    on("2031-01-02");
    spend("2029-12-31", 40);
    spend("2030-12-01", 30);
    spend("2030-12-31", 3);
    spend("2031-01-01", 900);
    expect(await get("/kpi/last-month")).toEqual({ value: 33, previous: 40 });
  });

  it("shows no value for a month without data, and no comparison without one a year before", async () => {
    on("2031-01-02");
    spend("2029-12-31", 40);
    expect(await get("/kpi/last-month")).toEqual({ value: null, previous: null });
    on("2030-01-02");
    expect(await get("/kpi/last-month")).toEqual({ value: 40, previous: null });
  });
});

describe("the series next to last year's", () => {
  it("holds the last twelve complete months, with gaps where there is no data", async () => {
    on("2031-03-15");
    spend("2029-03-05", 11);
    spend("2030-02-05", 12);
    spend("2030-03-05", 13);
    spend("2031-02-05", 14);
    spend("2031-03-05", 999);
    const { x, series } = (await get("/series/last-year")) as {
      x: string[];
      series: { key: string; values: unknown[] }[];
    };
    expect([x.length, x[0], x.at(-1)]).toEqual([12, "2030-03", "2031-02"]);
    expect(series.map(({ key, values }) => [key, values[0], values[1], values.at(-1)])).toEqual([
      ["total", 13, null, 14],
      ["lastYear", 11, null, 12],
    ]);
  });

  it("keeps to the months asked for, without the one in progress", async () => {
    on("2031-03-15");
    spend("2031-02-05", 14);
    expect(await get("/series/last-year?from=2031-02&to=2031-12")).toEqual({
      x: ["2031-02"],
      series: [
        { key: "total", values: [14] },
        { key: "lastYear", values: [null] },
      ],
    });
    expect(await get("/series/last-year?from=2031-03")).toEqual({
      x: [],
      series: [
        { key: "total", values: [] },
        { key: "lastYear", values: [] },
      ],
    });
    expect((await get("/series/last-year?to=2030-06")) as object).toMatchObject({ x: { 0: "2029-07", length: 12 } });
    for (const query of ["from=x", "to=2030", "from=1990-01"])
      expect((await harness.request(`/series/last-year?${query}`)).status, query).toBe(400);
  });
});
