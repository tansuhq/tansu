import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/index.ts";
import type { Pareto } from "../src/pareto.ts";

const dir = new URL("..", import.meta.url).pathname;
let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
  await harness.request("/categories");
});
afterEach(() => harness.close());

const spend = (date: string, amount: number, categoryId: number, merchant: string | null = null) =>
  harness.sql.all(
    "INSERT INTO expenses_transactions (date, precision, amount, category_id, merchant) VALUES (?, 'day', ?, ?, ?)",
    date,
    amount,
    categoryId,
    merchant,
  );
const get = async (query = "", from = harness) => (await (await from.request(`/pareto${query}`)).json()) as Pareto;

describe("pareto", () => {
  it("orders the categories by spending, with their share and the running one", async () => {
    spend("2030-01-01", 700, 3);
    spend("2030-01-02", 1_000, 1);
    spend("2030-02-02", 100, 3);
    spend("2030-02-03", 200, 5);
    expect(await get()).toEqual({
      rows: [
        { id: "1", label: "Housing", amount: 1_000, share: 0.5, cumulative: 0.5 },
        { id: "3", label: "Groceries", amount: 800, share: 0.4, cumulative: 0.9 },
        { id: "5", label: "Transport", amount: 200, share: 0.1, cumulative: 1 },
      ],
      total: 2_000,
      leftOut: { items: 0, amount: 0 },
    });
  });

  it("groups merchants whatever their case, and rows without one under a name", async () => {
    spend("2030-01-01", 300, 3, "Corner Shop");
    spend("2030-01-02", 200, 4, "corner shop");
    spend("2030-01-02", 100, 4, "Caffè");
    spend("2030-01-02", 50, 4, "CAFFÈ");
    spend("2030-01-03", 400, 1);
    expect((await get("?by=merchant")).rows.map(({ label, amount }) => [label, amount])).toEqual([
      ["Corner Shop", 500],
      ["No merchant", 400],
      ["CAFFÈ", 150],
    ]);
    const italian = await createHarness({ dir, plugin, instance: { language: "it" } });
    await italian.request("/categories");
    italian.sql.exec(
      "INSERT INTO expenses_transactions (date, precision, amount, category_id) VALUES ('2030-01-01', 'day', 1, 1)",
    );
    expect((await get("?by=merchant", italian)).rows[0]?.label).toBe("Senza esercente");
    italian.close();
  });

  it("takes refunds off their item, and leaves out one that comes to nothing or less", async () => {
    spend("2030-01-01", 1_000, 1);
    spend("2030-01-02", -400, 1);
    spend("2030-01-03", 500, 2);
    spend("2030-01-04", -500, 2);
    spend("2030-01-05", -30, 3);
    expect(await get()).toEqual({
      rows: [{ id: "1", label: "Housing", amount: 600, share: 1, cumulative: 1 }],
      total: 600,
      leftOut: { items: 2, amount: -30 },
    });
  });

  it("keeps ties in one order and makes the shares sum to one", async () => {
    for (let id = 12; id >= 1; id--) spend("2030-01-01", id > 9 ? 700 : 333, id);
    const { rows } = await get();
    expect(rows.map(({ id }) => Number(id))).toEqual([10, 11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(rows.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1, 12);
    expect(rows.at(-1)?.cumulative).toBe(1);
  });

  it("keeps to the months asked for, and answers one without spending", async () => {
    spend("2030-01-31", 1, 1);
    spend("2030-02-01", 2, 2);
    spend("2030-02-28", 4, 2);
    spend("2030-03-01", 8, 3);
    expect((await get("?from=2030-02&to=2030-02")).total).toBe(6);
    expect((await get("?from=2030-02")).total).toBe(14);
    expect(await get("?from=2031-01")).toEqual({ rows: [], total: 0, leftOut: { items: 0, amount: 0 } });
  });

  it("cuts the list and not the total, and draws the same as a chart", async () => {
    spend("2030-01-01", 600, 1);
    spend("2030-01-01", 300, 2);
    spend("2030-01-01", 100, 3);
    expect(await get("?limit=2")).toMatchObject({ rows: { length: 2, 1: { cumulative: 0.9 } }, total: 1_000 });
    expect(await (await harness.request("/chart/pareto?limit=2")).json()).toEqual({
      x: ["Housing", "Utilities"],
      series: [
        { key: "amount", values: [600, 300] },
        { key: "cumulative", values: [0.6, 0.9] },
      ],
    });
  });

  it("refuses a query it cannot read", async () => {
    for (const query of ["by=month", "from=2030", "to=x", "limit=0", "limit=501", "limit=a"])
      for (const path of ["/pareto", "/chart/pareto"])
        expect((await harness.request(`${path}?${query}`)).status, query).toBe(400);
  });
});
