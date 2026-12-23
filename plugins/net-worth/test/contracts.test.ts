import type { AssetAccount, AssetBalances, MultiClient } from "@tansuhq/contracts";
import { assetBalancesConformance } from "@tansuhq/contracts/conformance";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seed, start } from "./helpers.ts";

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
