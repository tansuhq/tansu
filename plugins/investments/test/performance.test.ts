import type { InvestmentKind } from "@tansuhq/contracts";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { before, drawdowns, type PortfolioDay, portfolio } from "../src/performance.ts";
import { type Quote, timeline } from "../src/timeline.ts";
import { caller, start } from "./helpers.ts";

type Line = [date: string, kind: InvestmentKind, quantity: number, amount: number, fees?: number];
/** An instrument with its transactions and its closes, a list of `[date, price]`. */
const part = (lines: Line[], closes: [date: string, price: number][] = []) => {
  const transactions = lines.map(([date, kind, quantity, amount, fees = 0], index) => ({
    ...{ id: index + 1, date, kind, quantity, amount, fees },
  }));
  const quotes = closes.map(([date, price]): Quote => ({ date, price, source: "provider" }));
  return { transactions, days: timeline(transactions, quotes, 100) };
};
const near = (value: number) => expect.closeTo(value, 10);
const field = <F extends keyof PortfolioDay>(days: readonly PortfolioDay[], name: F) => days.map((day) => day[name]);

const buy: Line = ["2030-01-01", "buy", 10, 100_000];
const closes: [string, number][] = [
  ["2030-01-01", 100],
  ["2030-01-02", 110],
  ["2030-01-03", 99],
  ["2030-01-06", 121],
  ["2030-01-07", 60.5],
];

describe("the portfolio", () => {
  it("of one instrument returns what its price does", () => {
    const days = portfolio([part([buy], closes)]);
    expect(field(days, "index")).toEqual([1, 1.1, 0.99, 1.21, 0.605].map(near));
    expect(field(days, "drawdown")).toEqual([0, 0, -0.1, 0, -0.5].map(near));
    expect(field(days, "drawdownDays")).toEqual([0, 0, 1, 0, 1]);
    expect(field(days, "gain")).toEqual([0, 10_000, -1_000, 21_000, -39_500]);
  });

  it("does not take money put in for a gain, nor money taken out for a loss", () => {
    const more: Line = ["2030-01-03", "buy", 90, 891_000];
    const less: Line = ["2030-01-06", "sell", 50, 605_000];
    const days = portfolio([part([buy, more, less], closes)]);
    expect(field(days, "index")).toEqual([1, 1.1, 0.99, 1.21, 0.605].map(near));
    expect(field(days, "value")).toEqual([100_000, 110_000, 990_000, 605_000, 302_500]);
    // Half the units, which cost 99.10 each on average, went for 121.
    expect(field(days, "gain").slice(2)).toEqual([-1_000, 219_000, -83_500]);
  });

  it("of several weighs each by what it is worth, and keeps the last price of one without a new one", () => {
    const small = part([["2030-01-01", "buy", 1, 100_000]], [["2030-01-02", 1_100]]);
    const large = part([["2030-01-01", "buy", 1, 300_000]], [["2030-01-03", 1_500]]);
    const days = portfolio([small, large]);
    expect(field(days, "value")).toEqual([400_000, 410_000, 260_000]);
    expect(field(days, "index")).toEqual([1, 1.025, 0.65].map(near));
  });

  it("counts dividends in the return, and fees only in the gain", () => {
    const cash: Line[] = [
      ["2029-12-31", "fee", 0, 999],
      ["2030-01-02", "dividend", 0, 11_000, 100],
      ["2030-01-04", "fee", 0, 700],
    ];
    const paid = part([["2030-01-01", "buy", 10, 100_000, 500], ...cash], closes.slice(0, 2));
    const days = portfolio([paid]);
    expect(field(days, "date")).toEqual(["2030-01-01", "2030-01-02", "2030-01-04"]);
    expect(field(days, "index")).toEqual([1, 1.21, 1.21].map(near));
    expect(field(days, "gain")).toEqual([-500, 20_400, 19_700]);
  });

  it("goes on from where it was when all is sold and something is bought again", () => {
    const sold: Line = ["2030-01-03", "sell", 10, 99_000];
    const again: Line = ["2030-01-06", "buy", 1, 12_100];
    const days = portfolio([part([buy, sold, again], closes)]);
    // What the price did in between was nobody's.
    expect(field(days, "index")).toEqual([1, 1.1, 0.99, 0.99, 0.495].map(near));
    expect(field(days, "value")).toEqual([100_000, 110_000, 0, 12_100, 6_050]);
    expect(field(days, "gain")).toEqual([0, 10_000, -1_000, -1_000, -7_050]);
  });

  it("does not move with a split", () => {
    const split: Line = ["2030-01-02", "buy", 10, 0];
    expect(field(portfolio([part([buy, split])]), "index")).toEqual([1, 1]);
  });

  it("is nothing without a trade", () => {
    expect(portfolio([])).toEqual([]);
    expect(portfolio([part([["2030-01-01", "dividend", 0, 5]])])).toEqual([]);
  });
});

describe("the drawdowns", () => {
  it("are the last one, the worst and the typical, over the days something was held", () => {
    const days = portfolio([part([buy], closes)]);
    expect(drawdowns(days)).toEqual({
      now: { depth: near(-0.5), days: 1 },
      worst: { depth: near(-0.5), days: 1 },
      typical: { depth: near(0), days: 0 },
    });
    const sold = portfolio([part([buy, ["2030-01-07", "sell", 10, 60_500]], closes)]);
    // The fall came on the day it was sold: from then on nothing is held.
    expect(drawdowns(sold)).toMatchObject({ now: { depth: near(0) }, worst: { depth: near(-0.1), days: 1 } });
    expect(drawdowns(sold)?.typical).toEqual({ depth: near(0), days: 0 });
  });

  it("have a median of the two in the middle when the days are even", () => {
    const days = portfolio([part([buy], closes.slice(0, 3).concat([["2030-01-10", 88]]))]);
    expect(drawdowns(days)?.typical).toEqual({ depth: near(-0.05), days: 0.5 });
    expect(drawdowns(days)?.worst).toEqual({ depth: near(-0.2), days: 8 });
  });

  it("are none for a portfolio that never was", () => expect(drawdowns([])).toBeNull());
});

it("the day before a month is the last one known, or none", () => {
  const days = portfolio([
    part(
      [buy],
      [
        ["2030-01-30", 101],
        ["2030-02-04", 105],
      ],
    ),
  ]);
  expect(before(days, "2030-02")).toMatchObject({ date: "2030-01-30", value: 101_000 });
  expect(before(days, "2030-07")).toMatchObject({ date: "2030-02-04" });
  expect(before(days, "2030-01")).toBeNull();
});

describe("what the pages ask for", () => {
  let harness: Harness;
  beforeEach(async () => {
    harness = await start();
  });
  afterEach(() => harness.close());
  const { get, send } = caller(() => harness);
  const json = async (path: string, query = {}) => (await get(path, query)).json();

  it("is empty without a trade", async () => {
    expect(await json("/kpi/value")).toEqual({ value: null, previous: null });
    for (const name of ["gain", "return", "drawdown"]) expect(await json(`/kpi/${name}`)).toEqual({ value: null });
    expect(await json("/drawdowns")).toEqual({ rows: [] });
    expect(await json("/allocation")).toEqual({ items: [] });
    expect(await json("/series/value")).toEqual({
      x: [],
      series: [
        { key: "value", values: [] },
        { key: "cost", values: [] },
      ],
    });
    expect(await json("/series/drawdown")).toEqual({ x: [], series: [{ key: "drawdown", values: [] }] });
  });

  it("is the whole portfolio, or one instrument of it", async () => {
    for (const symbol of ["TNSW", "TNSB"]) await send("/instruments", "POST", { symbol });
    const trades: object[] = [
      { instrumentId: 1, date: "2030-02-10", kind: "buy", quantity: 10, amount: 100_000 },
      { instrumentId: 2, date: "2030-04-10", kind: "buy", quantity: 1, amount: 50_000 },
      { instrumentId: 2, date: "2030-05-10", kind: "sell", quantity: 1, amount: 45_000 },
    ];
    for (const body of trades) await send("/transactions", "POST", body);
    for (const [date, price] of [
      ["2030-02-20", 80],
      ["2030-02-28", 120],
      ["2030-05-31", 110],
      ["2030-06-10", 90],
    ])
      await send("/prices", "POST", { instrumentId: 1, date, price });

    expect(await json("/kpi/value")).toEqual({ value: 90_000, previous: 110_000 });
    expect(await json("/kpi/value", { instrumentId: 2 })).toEqual({ value: 0, previous: 0 });
    expect(await json("/kpi/gain")).toEqual({ value: -15_000 });
    expect(await json("/kpi/gain", { instrumentId: 1 })).toEqual({ value: -10_000 });
    expect(await json("/kpi/return", { instrumentId: 1 })).toEqual({ value: near(-0.1) });
    expect(await json("/kpi/drawdown", { instrumentId: 1 })).toEqual({ value: near(-0.25) });
    expect(await json("/kpi/drawdown", { instrumentId: 2 })).toEqual({ value: near(0) });
    expect(await json("/allocation")).toEqual({
      items: [{ key: "1", label: "TNSW", value: 90_000, order: 1 }],
    });
    expect(await json("/drawdowns", { instrumentId: 1 })).toEqual({
      rows: [
        { id: "now", depth: near(-0.25), days: 102 },
        { id: "worst", depth: near(-0.25), days: 102 },
        { id: "typical", depth: near(-1 / 12), days: 10 },
      ],
    });
    expect(await json("/series/value")).toEqual({
      x: ["2030-02", "2030-03", "2030-04", "2030-05", "2030-06"],
      series: [
        { key: "value", values: [120_000, 120_000, 170_000, 110_000, 90_000] },
        { key: "cost", values: [100_000, 100_000, 150_000, 100_000, 100_000] },
      ],
    });
    // The worst day of each month, and none once nothing is held.
    expect(await json("/series/drawdown", { instrumentId: 1 })).toEqual({
      x: ["2030-02", "2030-03", "2030-04", "2030-05", "2030-06"],
      series: [{ key: "drawdown", values: [-0.2, 0, 0, -1 / 12, -0.25].map(near) }],
    });
    expect(await json("/series/drawdown", { instrumentId: 2 })).toEqual({
      x: ["2030-04", "2030-05", "2030-06"],
      series: [{ key: "drawdown", values: [0, null, null] }],
    });
    for (const path of ["/kpi/gain", "/series/value", "/drawdowns"])
      expect((await get(path, { instrumentId: "x" })).status).toBe(400);
  });

  it("stops where a chart does", async () => {
    await send("/instruments", "POST", { symbol: "TNSW" });
    const old = { instrumentId: 1, date: "1900-01-10", kind: "buy", quantity: 1, amount: 100 };
    await send("/transactions", "POST", old);
    const { x } = (await json("/series/value")) as { x: string[] };
    expect([x.length, x.at(-1)]).toEqual([1_000, "2030-06"]);
  });
});
