import type { AssetAccount, NetWorthSeries, SingleClient } from "@tansuhq/contracts";
import {
  assetsFixtureProvider,
  liabilitiesFixtureProvider,
  netWorthSeriesConformance,
} from "@tansuhq/contracts/conformance";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { seed, start } from "./helpers.ts";

let harness: Harness;
afterEach(() => harness.close());
const series = () => harness.provided("net-worth-series@1") as SingleClient<NetWorthSeries>;
const YEAR = { from: "2030-01", to: "2030-12" };

// Rule 20: a provider passes its contracts' conformance suites.
describe("net-worth-series@1 conformance", () => {
  for (const testCase of netWorthSeriesConformance.cases)
    it(testCase.name, async () => {
      const { today, own, others, liabilities } = testCase.fixture;
      harness = await start({
        now: `${today}T12:00:00Z`,
        providers: {
          "asset-balances@1": assetsFixtureProvider({ today, accounts: others }),
          "liabilities@1": liabilitiesFixtureProvider({ today, liabilities }),
        },
      });
      seed(harness, own);
      await testCase.run(series());
    });
});

const cash = (balance: number) => ({
  name: "Conto",
  class: "cash" as const,
  liquid: true,
  balances: [{ month: "2030-01", balance }],
});

describe("net worth", () => {
  const now = "2030-02-10T12:00:00Z";

  it("is the plugin's own accounts when no other plugin has any, or debts", async () => {
    harness = await start({ now });
    expect(await series().series(YEAR)).toEqual([]);
    seed(harness, [cash(5)]);
    const row = { assets: 5, liabilities: 0, netWorth: 5, byClass: [{ class: "cash", amount: 5 }] };
    expect(await series().series(YEAR)).toEqual([
      { month: "2030-01", ...row },
      { month: "2030-02", ...row },
    ]);
  });

  it("tells two providers' accounts apart when their ids are the same", async () => {
    const account: AssetAccount = {
      ...{ id: "1", name: "Conto", class: "cash", liquid: true },
      series: [{ month: "2030-02", balance: 7, carried: false }],
    };
    harness = await start({ now, providers: { "asset-balances@1": { accounts: () => [account] } } });
    seed(harness, [cash(5)]);
    expect((await series().series(YEAR)).map(({ assets }) => assets)).toEqual([5, 12]);
  });

  it("keeps a month between a debt paid off and the first asset", async () => {
    const schedule = [{ month: "2029-11", balance: 0, payment: 3, interest: 0, projected: false }];
    const debt = { id: "1", name: "Van", kind: "loan", schedule };
    harness = await start({ now, providers: { "liabilities@1": { list: () => [debt] } } });
    seed(harness, [cash(5)]);
    const rows = await series().series({ from: "2029-01", to: "2030-01" });
    expect(rows.map(({ month, netWorth }) => [month, netWorth])).toEqual([
      ["2029-11", 0],
      ["2029-12", 0],
      ["2030-01", 5],
    ]);
  });

  it("ignores what a provider says outside the range, and fails when one fails", async () => {
    let broken = false;
    const list = () => {
      if (broken) throw new Error("down");
      const outside = { month: "2031-01", balance: 9, payment: 0, interest: 0, projected: true };
      return [{ id: "1", name: "Roof", kind: "loan", schedule: [outside] }];
    };
    const later = { month: "2031-01", balance: 9, carried: false };
    const accounts = () => [{ id: "1", name: "Later", class: "cash", liquid: true, series: [later] }];
    harness = await start({ now, providers: { "liabilities@1": { list }, "asset-balances@1": { accounts } } });
    expect(await series().series(YEAR)).toEqual([]);
    broken = true;
    await expect(series().series(YEAR)).rejects.toMatchObject({ code: "provider_failed" });
  });

  it("announces a change of any asset or debt, and of nothing else", async () => {
    harness = await start({ now });
    await harness.dispatch("contract.changed", { contractId: "liabilities@1", months: ["2030-01"] });
    await harness.dispatch("contract.changed", { contractId: "asset-balances@1" });
    await harness.dispatch("contract.changed", { contractId: "net-worth-series@1" });
    await harness.dispatch("contract.changed", { contractId: "monthly-income@1" });
    expect(harness.emitted).toEqual([
      { contractId: "net-worth-series@1", months: ["2030-01"] },
      { contractId: "net-worth-series@1" },
    ]);
  });
});
