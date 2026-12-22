import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;
let harness: Harness;
beforeEach(async () => {
  // Its clock stands at 2030-01-15.
  harness = await createHarness({ dir, plugin });
});
afterEach(() => harness.close());

const send = async (method: string, body: unknown, path = "/recurring") => {
  const response = await harness.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};
const rent = {
  categoryId: 1,
  merchant: "Landlord",
  description: null,
  amount: 80_000,
  day: 31,
  firstMonth: "2030-01",
  lastMonth: null,
};
const add = async (more: Partial<Record<keyof typeof rent, unknown>> = {}) =>
  (await send("POST", { ...rent, ...more })).body.id as number;
const dates = () =>
  (harness.sql.all("SELECT date FROM expenses_transactions ORDER BY date, id") as { date: string }[]).map(
    ({ date }) => date,
  );
const run = async (now: string) => {
  harness.clock.set(now);
  await harness.runJob("recurring");
};

describe("recurring expenses", () => {
  it("write the current month at once and each new month from the job, once", async () => {
    await add();
    expect(dates()).toEqual(["2030-01-31"]);
    expect(harness.nextRun("recurring").toISOString()).toBe("2030-02-01T00:05:00.000Z");
    await run("2030-02-01T00:05:00Z");
    await run("2030-02-20T00:05:00Z");
    expect(dates()).toEqual(["2030-01-31", "2030-02-28"]);
    await run("2032-02-01T00:05:00Z");
    expect(dates()).toHaveLength(26);
    expect(dates().at(-1)).toBe("2032-02-29");
  });

  it("write ordinary rows: an edited one stays edited, a deleted one does not come back", async () => {
    await add();
    await run("2030-02-01T00:05:00Z");
    const { rows } = (await (await harness.request("/transactions")).json()) as {
      rows: { id: number; version: number; amount: number }[];
    };
    const [february, january] = rows;
    expect(january).toMatchObject({ amount: 80_000, category: "Housing", merchant: "Landlord", precision: "day" });
    expect((await send("DELETE", january, "/transactions")).status).toBe(200);
    expect((await send("PATCH", { ...february, amount: 1 }, "/transactions")).status).toBe(200);
    await run("2030-02-02T00:05:00Z");
    expect(dates()).toEqual(["2030-02-28"]);
    expect(harness.sql.all("SELECT amount FROM expenses_transactions")).toEqual([{ amount: 1 }]);
  });

  it("stop after the last month, and start with a first one still to come", async () => {
    await add({ lastMonth: "2030-02", day: 5 });
    await add({ firstMonth: "2030-03", day: 7 });
    expect(dates()).toEqual(["2030-01-05"]);
    await run("2030-04-01T00:05:00Z");
    expect(dates()).toEqual(["2030-01-05", "2030-02-05", "2030-03-07", "2030-04-07"]);
  });

  it("follow a change from the months not written yet", async () => {
    const id = await add({ lastMonth: "2030-01" });
    await run("2030-03-01T00:05:00Z");
    expect(dates()).toHaveLength(1);
    const edit = { ...rent, id, version: 1, amount: 85_000, day: 1 };
    expect(await send("PATCH", edit)).toEqual({ status: 200, body: { id, version: 2 } });
    expect(harness.sql.all("SELECT date, amount FROM expenses_transactions ORDER BY date")).toEqual([
      { date: "2030-01-31", amount: 80_000 },
      { date: "2030-02-01", amount: 85_000 },
      { date: "2030-03-01", amount: 85_000 },
    ]);
    expect((await send("PATCH", edit)).status).toBe(409);
    expect((await send("DELETE", { id, version: 1 })).status).toBe(409);
    expect((await send("DELETE", { id, version: 2 })).status).toBe(200);
    expect((await send("DELETE", { id, version: 2 })).status).toBe(404);
    expect((await send("PATCH", { ...edit, version: 2 })).status).toBe(404);
    expect(dates()).toHaveLength(3);
    expect(harness.sql.all("SELECT * FROM expenses_recurring_months")).toEqual([]);
  });

  it("announce the months they write, and nothing when they write none", async () => {
    await add({ firstMonth: "2029-12" });
    const months = (list: string[]) =>
      ["expense-transactions@1", "monthly-expenses@1"].map((contractId) => ({ contractId, months: list }));
    expect(harness.emitted).toEqual(months(["2029-12", "2030-01"]));
    harness.emitted.length = 0;
    await run("2030-01-20T00:05:00Z");
    expect(harness.emitted).toEqual([]);
    await run("2030-02-01T00:05:00Z");
    expect(harness.emitted).toEqual(months(["2030-02"]));
  });

  it("are listed with their category, and hold it", async () => {
    const id = await add();
    expect(await (await harness.request("/recurring")).json()).toEqual({
      rows: [{ ...rent, id, version: 1, category: "Housing" }],
    });
    harness.sql.exec("DELETE FROM expenses_transactions");
    const refused = await send("DELETE", { id: 1, version: 1 }, "/categories");
    expect(refused).toMatchObject({ status: 422, body: { error: { fields: { moveTo: expect.any(String) } } } });
    expect((await send("DELETE", { id: 1, version: 1, moveTo: 2 }, "/categories")).status).toBe(200);
    expect(await (await harness.request("/recurring")).json()).toMatchObject({ rows: [{ category: "Utilities" }] });
  });

  it("name every field that is wrong", async () => {
    const wrong = { ...rent, categoryId: 99, amount: 1.5, day: 32, firstMonth: "2030-13", lastMonth: "x" };
    expect(await send("POST", wrong)).toMatchObject({
      status: 422,
      body: {
        error: {
          fields: {
            categoryId: "expenses:errors.category",
            amount: "expenses:errors.amount",
            day: "expenses:errors.day",
            firstMonth: "expenses:errors.month",
            lastMonth: "expenses:errors.month",
          },
        },
      },
    });
    const fields = async (more: Record<string, unknown>) =>
      ((await send("POST", { ...rent, ...more })).body.error as { fields: unknown } | undefined)?.fields;
    expect(await fields({ lastMonth: "2029-12" })).toEqual({ lastMonth: "expenses:errors.lastMonth" });
    expect(await fields({ firstMonth: "2019-12" })).toEqual({ firstMonth: "expenses:errors.firstMonth" });
    expect(await fields({ firstMonth: "2020-01", lastMonth: "2020-01" })).toBeUndefined();
  });
});
