import type { AssetAccount, AssetBalances, MultiClient } from "@tansuhq/contracts";
import { type AssetsFixture, investmentBalancesConformance } from "@tansuhq/contracts/conformance";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { caller, start } from "./helpers.ts";

let harness: Harness;
afterEach(() => harness.close());

const { get, send, rows } = caller(() => harness);
const client = () => harness.provided("asset-balances@1") as MultiClient<AssetBalances>;
const listed = async (from: string, to: string): Promise<AssetAccount[]> =>
  (await client().accounts({ from, to })).flatMap(({ result }) => result);
const post = async (path: string, body: object) =>
  expect(await send(path, "POST", body)).toMatchObject({ status: 201 });

/** Trades and prices that leave each account with its balance and cost at each month's end. */
async function seed(accounts: AssetsFixture["accounts"]) {
  for (const [index, { name, balances }] of accounts.entries()) {
    const instrumentId = index + 1;
    await post("/instruments", { name, symbol: `TNS${instrumentId}` });
    let held = 0;
    for (const { month, balance, costBasis = 0 } of balances) {
      const one = { instrumentId, quantity: 1 };
      if (held > 0) await post("/transactions", { ...one, date: `${month}-01`, kind: "sell", amount: 700 });
      held = balance > 0 ? 1 : 0;
      if (held === 0) continue;
      await post("/transactions", { ...one, date: `${month}-02`, kind: "buy", amount: costBasis - 1, fees: 1 });
      await post("/prices", { instrumentId, date: `${month}-10`, price: balance / 100 });
    }
  }
}

// Rule 20: a provider passes its contracts' conformance suites.
describe("asset-balances@1 conformance", () => {
  for (const testCase of investmentBalancesConformance.cases)
    it(testCase.name, async () => {
      harness = await start({ now: `${testCase.fixture.today}T12:00:00Z` });
      await seed(testCase.fixture.accounts);
      await testCase.run(client());
    });
});

const buy = { instrumentId: 1, date: "2030-01-10", kind: "buy", quantity: 10, amount: 100_000, fees: 500 };
const history = vi.fn();
const withPrices = async (answer: unknown) => {
  history.mockReset().mockImplementation(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  harness = await start({ providers: { "price-history@1": { history, latest: async () => null } } });
  await post("/instruments", { name: "World", symbol: "TNSW", exchange: "XETR", isin: "XX0000000011" });
  await post("/transactions", buy);
};
const series = (currency: string, ...closes: [date: string, close: number][]) => ({
  currency,
  closes: closes.map(([date, close]) => ({ date, close })),
  asOf: "2030-06-15T06:00:00Z",
});
const balances = async (from: string, to: string) =>
  (await listed(from, to))[0]?.series.map(
    ({ month, balance, carried }) => `${month} ${balance}${carried ? " carried" : ""}`,
  );
const closes = [
  ["2030-01-31", 101],
  ["2030-02-28", 110],
  ["2030-06-14", 120],
] as [string, number][];

describe("with a price plugin", () => {
  it("each month end is worth its last close, and a month without one the close before", async () => {
    await withPrices(series("EUR", ...closes));
    expect(await balances("2029-12", "2030-12")).toEqual([
      ...["2030-01 101000", "2030-02 110000", "2030-03 110000 carried", "2030-04 110000 carried"],
      ...["2030-05 110000 carried", "2030-06 120000"],
    ]);
    const instrument = { symbol: "TNSW", exchange: "XETR", isin: "XX0000000011" };
    expect(history).toHaveBeenLastCalledWith({ instrument, from: "2030-01-10", to: "2030-06-15" });
    await listed("2030-01", "2030-02");
    expect(history).toHaveBeenLastCalledWith({ instrument, from: "2030-01-10", to: "2030-02-28" });
    expect(await rows("/holdings")).toEqual([
      {
        ...{ id: 1, name: "World", symbol: "TNSW", units: 10, cost: 100_500, value: 120_000 },
        ...{ price: 120, priceDate: "2030-06-14", priceSource: "provider", gain: 19_500, note: null },
        gainRate: 19_500 / 100_500,
      },
    ]);
  });

  it("a price in another currency is never used, and the holding says so", async () => {
    await withPrices(series("USD", ...closes));
    expect(await balances("2030-06", "2030-06")).toEqual(["2030-06 100000 carried"]);
    expect(await rows("/holdings")).toMatchObject([{ value: 100_000, priceSource: "trade", note: "currency" }]);
    // One typed by hand is in the base currency.
    await post("/prices", { instrumentId: 1, date: "2030-06-01", price: 107 });
    expect(await rows("/holdings")).toMatchObject([{ value: 107_000, priceSource: "hand", note: "currency" }]);
  });

  it("one that fails leaves the prices already here, and says so", async () => {
    await withPrices(new Error("down"));
    expect(await balances("2030-06", "2030-06")).toEqual(["2030-06 100000 carried"]);
    expect(await rows("/holdings")).toMatchObject([{ value: 100_000, note: "unavailable" }]);
    expect(harness.logs).toContainEqual(expect.objectContaining({ level: "warn" }));
  });

  it("one that does not know the instrument says nothing", async () => {
    await withPrices(null);
    expect(await rows("/holdings")).toMatchObject([{ value: 100_000, priceDate: "2030-01-10", note: null }]);
  });

  it("new prices are new balances", async () => {
    await withPrices(null);
    harness.emitted.length = 0;
    await harness.dispatch("contract.changed", { contractId: "price-history@1", months: ["2030-05"] });
    await harness.dispatch("contract.changed", { contractId: "price-history@1" });
    await harness.dispatch("contract.changed", { contractId: "asset-balances@1" });
    expect(harness.emitted).toEqual([
      { contractId: "asset-balances@1", months: ["2030-05"] },
      { contractId: "asset-balances@1" },
    ]);
  });
});

describe("without a price plugin", () => {
  it("what is sold leaves the table and stays in the balances, at zero", async () => {
    harness = await start();
    await post("/instruments", { symbol: "TNSW" });
    await post("/instruments", { symbol: "TNSB" });
    await post("/transactions", buy);
    await post("/transactions", { ...buy, date: "2030-02-10", kind: "sell" });
    expect(await rows("/holdings")).toEqual([]);
    expect(await balances("2030-01", "2030-03")).toEqual(["2030-01 100000", "2030-02 0", "2030-03 0 carried"]);
    expect(await listed("2030-01", "2030-06")).toHaveLength(1);
    // The purchase gone, the sale has nothing to take from: the table says so.
    await send("/transactions", "DELETE", { id: 1, version: 1 });
    expect(await rows("/holdings")).toMatchObject([{ units: 0, cost: 0, gainRate: null, note: "oversold" }]);
  });

  it("units that came for nothing have no price until someone gives one", async () => {
    harness = await start();
    await post("/instruments", { symbol: "TNSW" });
    await post("/transactions", { ...buy, amount: 0, fees: 0 });
    expect(await rows("/holdings")).toMatchObject([{ value: 0, price: null, priceDate: null, note: "noPrice" }]);
    expect((await get("/holdings")).status).toBe(200);
  });

  it("each write announces the months it touched, and a refused one none", async () => {
    harness = await start();
    const told = async (path: string, method: string, body: object) => {
      harness.emitted.length = 0;
      await send(path, method, body);
      return harness.emitted.map(({ months }) => months ?? "all");
    };
    const world = { symbol: "TNSW" };
    expect(await told("/instruments", "POST", world)).toEqual(["all"]);
    expect(await told("/instruments", "POST", world)).toEqual([]);
    expect(await told("/instruments", "PATCH", { ...world, id: 1, version: 1, name: "World" })).toEqual(["all"]);
    expect(await told("/instruments", "PATCH", { ...world, id: 1, version: 1 })).toEqual([]);
    const price = { instrumentId: 1, date: "2030-05-31", price: 5 };
    for (const [path, body] of [
      ["/transactions", buy],
      ["/prices", price],
    ] as const) {
      const month = body.date.slice(0, 7);
      const row = { ...body, id: 1, version: 1 };
      expect(await told(path, "POST", body)).toEqual([[month]]);
      expect(await told(path, "POST", { ...body, date: "x" })).toEqual([]);
      expect(await told(path, "PATCH", { ...row, date: "2030-02-01" })).toEqual([["2030-02", month].sort()]);
      expect(await told(path, "PATCH", row)).toEqual([]);
      expect(await told(path, "DELETE", row)).toEqual([]);
      expect(await told(path, "DELETE", { ...row, version: 2 })).toEqual([["2030-02"]]);
    }
    expect(await told("/instruments", "DELETE", { id: 1, version: 2 })).toEqual(["all"]);
  });
});
