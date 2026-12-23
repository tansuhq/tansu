import type { NetWorthMonth, NetWorthSeries } from "../assets.ts";
import type { SingleClient } from "../define.ts";
import type { Money } from "../money.ts";
import type { IsoDate, Month, MonthRange } from "../time.ts";
import type { AssetFixtureAccount } from "./assets.ts";
import type { LiabilitiesFixture } from "./liabilities.ts";
import { rangeCases, repeatCase, same } from "./query.ts";
import { type ConformanceCase, type ConformanceSuite, expectThat } from "./suite.ts";

/**
 * What the net-worth provider's tests set up before a case: accounts it
 * stores itself, accounts another provider of `asset-balances@1` answers
 * with (`assetsFixtureProvider`), and what a provider of `liabilities@1`
 * does (`liabilitiesFixtureProvider`).
 */
export type NetWorthFixture = {
  today: IsoDate;
  own: readonly AssetFixtureAccount[];
  others: readonly AssetFixtureAccount[];
  liabilities: LiabilitiesFixture["liabilities"];
};

// Synthetic, as every fixture is (rule 9). July is the current month.
const FIXTURE: NetWorthFixture = {
  today: "2030-07-15",
  own: [
    {
      name: "Conto",
      class: "cash",
      liquid: true,
      balances: [
        { month: "2030-03", balance: 50_001 },
        { month: "2030-05", balance: 70_002 },
      ],
    },
    { name: "Home", class: "property", liquid: false, balances: [{ month: "2030-05", balance: 900_000 }] },
  ],
  others: [
    { name: "Fund", class: "investments", liquid: true, balances: [{ month: "2030-04", balance: 30_003 }] },
    // The class of an own account, in another provider.
    { name: "Elsewhere", class: "cash", liquid: true, balances: [{ month: "2030-06", balance: 4 }] },
  ],
  liabilities: [
    {
      name: "Loan",
      kind: "loan",
      schedule: [
        // Before the first asset: net worth starts below zero.
        { month: "2030-02", balance: 100_000, payment: 0, interest: 0 },
        { month: "2030-03", balance: 60_000, payment: 40_100, interest: 100 },
        { month: "2030-04", balance: 0, payment: 60_050, interest: 50 },
      ],
    },
    { name: "Mortgage", kind: "mortgage", schedule: [{ month: "2030-05", balance: 800_000, payment: 0, interest: 0 }] },
  ],
};
const ALL: MonthRange = { from: "2029-01", to: "2031-12" };

// Worked out by hand from the fixture: assets by class, then what is owed.
const EXPECTED: readonly [Month, Partial<Record<string, Money>>, Money][] = [
  ["2030-02", {}, 100_000],
  ["2030-03", { cash: 50_001 }, 60_000],
  ["2030-04", { cash: 50_001, investments: 30_003 }, 0],
  ["2030-05", { cash: 70_002, investments: 30_003, property: 900_000 }, 800_000],
  ["2030-06", { cash: 70_006, investments: 30_003, property: 900_000 }, 800_000],
  ["2030-07", { cash: 70_006, investments: 30_003, property: 900_000 }, 800_000],
];

type Client = SingleClient<NetWorthSeries>;
const testCase = (
  name: string,
  run: (client: Client) => Promise<void>,
  fixture = FIXTURE,
): ConformanceCase<NetWorthFixture, Client> => ({ name, fixture, run });

const byMonth = async (client: Client, range = ALL) =>
  new Map((await client.series(range)).map((row) => [row.month, row]));
const total = (row: NetWorthMonth) => row.byClass.reduce((sum, { amount }) => sum + amount, 0);

export const netWorthSeriesConformance: ConformanceSuite<NetWorthFixture, Client> = {
  contractId: "net-worth-series@1",
  cases: [
    ...rangeCases<NetWorthFixture, Client>(FIXTURE, (client, range) => client.series(range)),
    repeatCase<NetWorthFixture, Client>(FIXTURE, (client) => client.series(ALL)),
    testCase(
      "answers nothing owned and nothing owed with no months",
      async (client) => expectThat((await client.series(ALL)).length === 0, "no months"),
      { ...FIXTURE, own: [], others: [], liabilities: [] },
    ),
    testCase("runs from the first month with an asset or a liability to the current one", async (client) => {
      const months = (await client.series(ALL)).map(({ month }) => month);
      const want = EXPECTED.map(([month]) => month);
      expectThat(same(months, want), "every month once, in order");
      const some = (await client.series({ from: "2030-04", to: "2030-05" })).map(({ month }) => month);
      expectThat(same(some, ["2030-04", "2030-05"]), "a narrower range answers its months");
      expectThat((await client.series({ from: "2030-08", to: "2031-01" })).length === 0, "none after the current one");
    }),
    testCase("sums every provider's assets and liabilities", async (client) => {
      const got = await byMonth(client);
      for (const [month, classes, liabilities] of EXPECTED) {
        const assets = Object.values(classes).reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
        expectThat(got.get(month)?.assets === assets, `${month}: assets`);
        expectThat(got.get(month)?.liabilities === liabilities, `${month}: liabilities`);
      }
    }),
    testCase("subtracts the liabilities, below zero if need be", async (client) => {
      const got = await byMonth(client);
      for (const { month, assets, liabilities, netWorth } of got.values())
        expectThat(netWorth === assets - liabilities, `${month}: net worth`);
      expectThat((got.get("2030-02")?.netWorth ?? 0) < 0, "a month with only debts is below zero");
    }),
    testCase("splits the assets by class", async (client) => {
      const got = await byMonth(client);
      for (const [month, classes] of EXPECTED) {
        const row = got.get(month) as NetWorthMonth;
        expectThat(total(row) === row.assets, `${month}: the split adds up to the assets`);
        const lines = (list: [string, Money | undefined][]) =>
          list
            // A class with nothing in it may be listed with zero or left out.
            .filter(([, amount]) => amount)
            .map(([name, amount]) => `${name} ${amount}`)
            .sort();
        expectThat(
          same(lines(row.byClass.map((c) => [c.class, c.amount])), lines(Object.entries(classes))),
          `${month}: each class's own sum, once`,
        );
      }
    }),
    testCase(
      "counts zero liabilities when nothing is owed",
      async (client) => {
        const rows = await client.series(ALL);
        expectThat(rows[0]?.month === "2030-03", "starts with the first asset");
        expectThat(
          rows.every((row) => row.liabilities === 0 && row.netWorth === row.assets),
          "net worth is the assets",
        );
      },
      { ...FIXTURE, liabilities: [] },
    ),
  ],
};
