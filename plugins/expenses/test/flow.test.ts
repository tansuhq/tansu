import { type MonthRange, monthsInRange } from "@tansuhq/contracts";
import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { SankeyDataSchema } from "@tansuhq/ui/spec";
import { afterEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import type { Flow } from "../src/flow.ts";
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;
let harness: Harness;
afterEach(() => harness.close());

type Received = Record<string, Record<string, number>>;
/** An income provider that holds `received`: amounts by source, by month. */
const provider = (received: Received) => {
  const names = [...new Set(Object.values(received).flatMap((sources) => Object.keys(sources)))];
  return {
    sources: async () => names.map((name, i) => ({ id: `s${i}`, name, kind: "work" })),
    series: async (range: MonthRange) =>
      [...monthsInRange(range)].map((month) => {
        const bySource = Object.entries(received[month] ?? {}).map(([name, amount]) => ({
          sourceId: `s${names.indexOf(name)}`,
          amount,
        }));
        const total = bySource.reduce((sum, { amount }) => sum + amount, 0);
        return { month, status: bySource.length === 0 ? "none" : "complete", total, bySource };
      }),
  };
};
// Starter categories: 1 Housing, 3 Groceries, 5 the fifth.
const start = async (received: Received | null, spent: [string, number, number][], language = "en") => {
  harness = await createHarness({
    dir,
    plugin,
    now: "2030-03-10T12:00:00Z",
    instance: { language },
    ...(received ? { providers: { "monthly-income@1": provider(received) } } : {}),
  });
  for (const [date, categoryId, amount] of spent)
    await harness.request("/transactions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date, categoryId, amount }),
    });
};
const get = async (query = "") => {
  const response = await harness.request(`/chart/income-flow${query}`);
  return { status: response.status, body: await response.json() };
};
/** The chart as `from > to: amount` lines, after checking its shape and that it balances. */
const lines = async (query = "") => {
  const { nodes, links } = SankeyDataSchema.parse((await get(query)).body) as Flow;
  const through = (end: "source" | "target") =>
    links.filter((link) => link[end] === "total").reduce((sum, { value }) => sum + value, 0);
  expect(through("target")).toBe(through("source"));
  const label = (key: string) => nodes.find((node) => node.key === key)?.label;
  return links.map(({ source, target, value }) => `${label(source)} > ${label(target)}: ${value}`);
};

describe("income flowing into categories", () => {
  it("saves what is left of a surplus, to the minor unit", async () => {
    await start({ "2030-01": { Pay: 100_001, Flat: 33_333 }, "2030-02": { Pay: 100_001 } }, [
      ["2030-01-05", 1, 70_007],
      ["2030-02-05", 1, 70_007],
      ["2030-02-06", 3, 1],
    ]);
    expect(await lines()).toEqual([
      "Pay > Available: 200002",
      "Flat > Available: 33333",
      "Available > Housing: 140014",
      "Available > Groceries: 1",
      "Available > Saved: 93320",
    ]);
  });

  it("draws a deficit from savings", async () => {
    await start({ "2030-01": { Pay: 1_000 } }, [["2030-01-05", 1, 1_001]]);
    expect(await lines()).toEqual([
      "Pay > Available: 1000",
      "Drawn from savings > Available: 1",
      "Available > Housing: 1001",
    ]);
  });

  it("draws everything from savings without income, and saves everything without spending", async () => {
    await start({}, [["2030-01-05", 1, 500]]);
    expect(await lines()).toEqual(["Drawn from savings > Available: 500", "Available > Housing: 500"]);
    harness.close();
    await start({ "2030-01": { Pay: 500 } }, []);
    expect(await lines()).toEqual(["Pay > Available: 500", "Available > Saved: 500"]);
  });

  it("shows neither side of an even month's difference, and nothing for an empty one", async () => {
    await start({ "2030-01": { Pay: 500 } }, [["2030-01-05", 1, 500]]);
    expect(await lines()).toEqual(["Pay > Available: 500", "Available > Housing: 500"]);
    expect(await lines("?from=2030-02&to=2030-02")).toEqual([]);
    expect(await lines("?from=2030-04")).toEqual([]);
  });

  it("counts a category's net refund as money in, and a source's net correction as money out", async () => {
    await start({ "2030-01": { Pay: 1_000, Bonus: -40 } }, [
      ["2030-01-05", 1, 300],
      ["2030-01-06", 3, 20],
      ["2030-01-07", 3, -120],
      ["2030-01-08", 5, 9],
      ["2030-01-09", 5, -9],
    ]);
    expect(await lines()).toEqual([
      "Pay > Available: 1000",
      "Groceries > Available: 100",
      "Available > Housing: 300",
      "Available > Bonus: 40",
      "Available > Saved: 760",
    ]);
  });

  it("reads both sides over the same months, and gives categories their colour", async () => {
    await start({ "2029-12": { Pay: 7 }, "2030-01": { Pay: 50 }, "2030-04": { Pay: 9 } }, [
      ["2029-12-31", 1, 3],
      ["2030-01-31", 3, 20],
      ["2030-04-01", 1, 4],
    ]);
    expect(await lines("?from=2030-01&to=2030-12")).toEqual([
      "Pay > Available: 50",
      "Available > Groceries: 20",
      "Available > Saved: 30",
    ]);
    const { nodes } = (await get("?from=2030-01&to=2030-12")).body as Flow;
    expect(nodes.map(({ key, order }) => [key, order])).toEqual([
      ["source:s0", undefined],
      ["total", undefined],
      ["category:3", 3],
      ["saved", undefined],
    ]);
  });

  it("speaks the instance's language", async () => {
    await start({ "2030-01": { Pay: 5 } }, [], "it");
    expect(await lines()).toEqual(["Pay > Disponibile: 5", "Disponibile > Risparmiato: 5"]);
  });

  it("says that an income plugin enables it when there is none, and refuses a wrong range", async () => {
    await start(null, [["2030-01-05", 1, 500]]);
    expect(await get()).toEqual({ status: 200, body: { unavailable: "expenses:unavailable.income" } });
    expect(en.unavailable.income).toMatch(/income plugin/);
    expect((await get("?from=2030")).status).toBe(400);
  });
});
