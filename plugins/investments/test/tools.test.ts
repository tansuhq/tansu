import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { caller, start } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start();
});
afterEach(() => harness.close());
const { get, send, rows } = caller(() => harness);

const run = async (input: object = {}) => {
  const outcome = await harness.runTool("portfolio", input);
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`, { cause: outcome.error });
  return outcome.value;
};
const add = async (path: string, body: object) => {
  const { status, body: answer } = await send(path, "POST", body);
  expect(status, JSON.stringify(answer)).toBe(201);
  return answer.id as number;
};
const trade = (instrumentId: number, date: string, kind: string, quantity: number, amount: number) =>
  add("/transactions", { instrumentId, date, kind, quantity, amount });

/** Ten units bought at 100 and now worth 120; four bought at 50 and all sold at 60. */
const invest = async () => {
  const acme = await add("/instruments", { name: "Acme World", symbol: "ACME" });
  const zeta = await add("/instruments", { name: "Zeta Bond", symbol: "ZETA" });
  await trade(acme, "2029-05-02", "buy", 10, 100_000);
  await trade(zeta, "2029-05-02", "buy", 4, 20_000);
  await trade(zeta, "2029-06-03", "sell", 4, 24_000);
  await add("/prices", { instrumentId: acme, date: "2030-05-20", price: 80 });
  await add("/prices", { instrumentId: acme, date: "2030-06-10", price: 120 });
};

describe("the portfolio tool", () => {
  it("answers the overview page's figures", async () => {
    await invest();
    const answer = await run();
    expect(answer).toMatchObject({
      currency: "EUR",
      holdings: [
        {
          ...{ name: "Acme World", symbol: "ACME", units: 10, price: 120, priceDate: "2030-06-10" },
          ...{ value: "1200.00", cost: "1000.00", gain: "200.00", gainRate: 0.2 },
        },
      ],
      performance: {
        ...{ since: "2029-05-02", asOf: "2030-06-10", value: "1200.00", cost: "1000.00", gain: "240.00" },
        ...{ valueAtLastMonthEnd: "800.00", drawdowns: { now: { depth: 0, days: 0 } } },
      },
    });
    expect(answer).not.toHaveProperty("months");
    const kpi = async (path: string) => (await get(path)).json() as Promise<{ value: number }>;
    expect((await kpi("/kpi/gain")).value).toBe(24_000);
    expect((await kpi("/kpi/value")).value).toBe(120_000);
    const performance = answer.performance as { return: number; yearlyReturn: number };
    expect(performance.return).toBeCloseTo((await kpi("/kpi/return")).value, 4);
    expect(performance.yearlyReturn).toBeGreaterThan(0);
    expect(performance.yearlyReturn).toBeLessThan(performance.return);
    expect(await rows("/holdings")).toHaveLength(1);
  });

  it("follows one instrument, by symbol or by part of its name, month by month", async () => {
    await invest();
    const zeta = await run({ instrument: "zeta" });
    expect(zeta).toMatchObject({ holdings: [], performance: { value: "0.00", gain: "40.00", yearlyReturn: null } });
    const acme = await run({ instrument: "world", by_month: true });
    expect((acme.months as object[]).slice(-2)).toEqual([
      { month: "2030-05", value: "800.00", cost: "1000.00" },
      { month: "2030-06", value: "1200.00", cost: "1000.00" },
    ]);
    await expect(run({ instrument: "moon" })).rejects.toThrow(/refused: no instrument is "moon".*Acme World \(ACME\)/);
  });

  it("says when a value is in doubt, and holds nothing on a new instance", async () => {
    expect(await run({ by_month: true })).toEqual({ currency: "EUR", holdings: [], performance: null, months: [] });
    await expect(run({ instrument: "x" })).rejects.toThrow(/none was ever traded/);
    const gift = await add("/instruments", { name: "Gift", symbol: "GIFT" });
    await trade(gift, "2030-06-01", "buy", 3, 0);
    expect(await run()).toMatchObject({
      holdings: [{ price: null, value: "0.00", note: expect.stringMatching(/no price is known/) }],
    });
  });
});
