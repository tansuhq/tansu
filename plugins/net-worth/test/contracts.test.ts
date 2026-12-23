import type { AssetAccount, AssetBalances, MultiClient } from "@tansuhq/contracts";
import { assetBalancesConformance } from "@tansuhq/contracts/conformance";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { caller, seed, start } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start();
});
afterEach(() => harness.close());

const assets = () => harness.provided("asset-balances@1") as MultiClient<AssetBalances>;
const listed = async (from: string, to: string): Promise<AssetAccount[]> =>
  (await assets().accounts({ from, to })).flatMap(({ result }) => result);

// Rule 20: a provider passes its contracts' conformance suites.
describe("asset-balances@1 conformance", () => {
  for (const testCase of assetBalancesConformance.cases)
    it(testCase.name, async () => {
      const { today, accounts } = testCase.fixture;
      harness.clock.set(`${today}T12:00:00Z`);
      seed(harness, accounts);
      await testCase.run(assets());
    });
});

describe("which balance of a month counts", () => {
  const connector = (source: string, balance: number, month = "2030-02") =>
    harness.sql.all(
      `INSERT INTO net_worth_balances (account_id, month, balance, connector, external_id)
       VALUES (1, ?, ?, ?, 'x')`,
      month,
      balance,
      source,
    );

  it("is the one added last, unless one was entered by hand", async () => {
    harness.clock.set("2030-03-15T12:00:00Z");
    seed(harness, [{ name: "Conto", class: "cash", liquid: true, balances: [{ month: "2030-01", balance: 5 }] }]);
    connector("csv:a", 10);
    connector("csv:b", 20);
    connector("csv:c", 30, "2030-01");
    const [conto] = await listed("2030-01", "2030-12");
    expect(conto?.series).toEqual([
      { month: "2030-01", balance: 5, carried: false },
      { month: "2030-02", balance: 20, carried: false },
      { month: "2030-03", balance: 20, carried: true },
    ]);
  });

  it("is none for an account without balances, or with its first one ahead", async () => {
    harness.clock.set("2030-03-15T12:00:00Z");
    seed(harness, [{ name: "Conto", class: "cash", liquid: true, balances: [] }]);
    connector("csv:a", 10, "2030-04");
    expect(await listed("2030-01", "2030-12")).toEqual([]);
  });
});

describe("an account another plugin reports from a month on", () => {
  const { send, rows } = caller(() => harness);
  const mark = async (elsewhereFrom: string | null) => {
    const [row] = await rows("/accounts");
    const { id, version, name, liquid } = row as NonNullable<typeof row>;
    const body = { id, version, name, liquid, class: "investments", elsewhereFrom };
    expect((await send("/accounts", "PATCH", body)).status).toBe(200);
  };
  const worth = async (from = "2030-01") =>
    (await listed(from, "2030-12")).map(({ series }) =>
      series.map((m) => `${m.month} ${m.balance} ${m.costBasis ?? "-"} ${m.carried}`),
    );
  beforeEach(() => {
    harness.clock.set("2030-04-15T12:00:00Z");
    const balances = [
      { month: "2030-01", balance: 10, costBasis: 8 },
      { month: "2030-04", balance: 40, costBasis: 9 },
    ];
    seed(harness, [{ name: "Fund", class: "investments", liquid: true, balances }]);
  });
  const whole = [["2030-01 10 8 false", "2030-02 10 8 true", "2030-03 10 8 true", "2030-04 40 9 false"]];

  it("keeps its balances before that month and counts zero from it on", async () => {
    expect(await worth()).toEqual(whole);
    await mark("2030-03");
    expect(await worth()).toEqual([
      ["2030-01 10 8 false", "2030-02 10 8 true", "2030-03 0 - false", "2030-04 0 - true"],
    ]);
    expect(await worth("2030-04")).toEqual([["2030-04 0 - true"]]);
  });

  it("comes back whole when the mark is cleared, and is not there when it never counted here", async () => {
    await mark("2030-01");
    expect(await worth()).toEqual([]);
    await mark(null);
    expect(await worth()).toEqual(whole);
    // A month ahead changes nothing yet.
    await mark("2030-05");
    expect(await worth()).toEqual(whole);
  });
});
