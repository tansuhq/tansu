import type { AssetAccount, AssetBalances, AssetClass, AssetMonth } from "../assets.ts";
import type { ContractImplementation, MultiClient } from "../define.ts";
import type { Money } from "../money.ts";
import { addMonths, type IsoDate, type Month, type MonthRange, monthsBetween, monthsInRange } from "../time.ts";
import { rangeCases, repeatCase, same } from "./query.ts";
import { type ConformanceCase, type ConformanceSuite, expectThat } from "./suite.ts";

type Recorded = { month: Month; balance: Money; costBasis?: Money | undefined };

/** An account to store, with the balances someone recorded. A provider assigns its own ids. */
export type AssetFixtureAccount = {
  name: string;
  class: AssetClass;
  liquid: boolean;
  balances: readonly Recorded[];
};

/** What an asset provider seeds before a case. */
export type AssetsFixture = { today: IsoDate; accounts: readonly AssetFixtureAccount[] };

// Synthetic, as every fixture is (rule 9). July is the current month.
const FIXTURE: AssetsFixture = {
  today: "2030-07-15",
  accounts: [
    {
      name: "Conto & contanti",
      class: "cash",
      liquid: true,
      balances: [
        { month: "2030-02", balance: 120_001 },
        { month: "2030-03", balance: 99_999 },
        // The same value recorded again is a new value.
        { month: "2030-06", balance: 99_999 },
      ],
    },
    {
      name: "Index fund",
      class: "investments",
      liquid: true,
      balances: [
        { month: "2029-10", balance: 1_000_007, costBasis: 900_000 },
        { month: "2030-07", balance: 1_100_013, costBasis: 950_000 },
      ],
    },
    // Closed in April.
    {
      name: "Old savings",
      class: "cash",
      liquid: false,
      balances: [
        { month: "2030-01", balance: 5_000 },
        { month: "2030-04", balance: 0 },
      ],
    },
    { name: "Home", class: "property", liquid: false, balances: [{ month: "2030-05", balance: 20_000_000 }] },
  ],
};
/** The same months for a provider that only has investments, and always knows what was paid in. */
const INVESTMENTS: AssetsFixture = {
  today: FIXTURE.today,
  accounts: FIXTURE.accounts.map(({ name, balances }) => ({
    ...{ name, class: "investments", liquid: true },
    balances: balances.map((row) => ({ costBasis: row.balance, ...row })),
  })),
};
const ALL: MonthRange = { from: "2029-01", to: "2030-12" };

function seriesOf(balances: readonly Recorded[], today: IsoDate, range: MonthRange): AssetMonth[] {
  const first = balances[0]?.month;
  const now = today.slice(0, 7);
  if (first === undefined || first > now) return [];
  const recorded = new Map(balances.map((row) => [row.month, row]));
  let last = balances[0] as Recorded;
  const months = Array.from({ length: monthsBetween(first, now) + 1 }, (_, i) => {
    const month = addMonths(first, i);
    const row = recorded.get(month);
    last = row ?? last;
    return { ...last, month, carried: row === undefined };
  });
  return months.filter(({ month }) => month >= range.from && month <= range.to);
}

/** A correct provider of the fixture: what the suite compares with, and a fake for a consumer's tests. */
export function assetsFixtureProvider({ today, accounts }: AssetsFixture): ContractImplementation<AssetBalances> {
  return {
    accounts: (range) =>
      accounts
        .map(({ balances, ...account }, i) => ({
          id: `a${i + 1}`,
          ...account,
          series: seriesOf(balances, today, range),
        }))
        .filter(({ series }) => series.length > 0),
  };
}

type Client = MultiClient<AssetBalances>;
const only = async (client: Client, range: MonthRange): Promise<AssetAccount[]> =>
  (await client.accounts(range)).flatMap(({ result }) => result);

const suiteOf = (fixture: AssetsFixture): ConformanceSuite<AssetsFixture, Client> => {
  const testCase = (name: string, run: (client: Client) => Promise<void>): ConformanceCase<AssetsFixture, Client> => ({
    name,
    fixture,
    run,
  });
  return {
    contractId: "asset-balances@1",
    cases: [
      ...rangeCases<AssetsFixture, Client>(fixture, only),
      repeatCase<AssetsFixture, Client>(fixture, (client) => only(client, ALL)),
      {
        name: "answers an empty store with no accounts",
        fixture: { today: fixture.today, accounts: [] },
        run: async (client) => expectThat((await only(client, ALL)).length === 0, "nothing is owned"),
      },
      testCase("lists each account once, with its class and whether it is liquid", async (client) => {
        const listed = await only(client, ALL);
        const line = (account: { name: string; class: AssetClass; liquid: boolean }) =>
          `${account.name} ${account.class} ${account.liquid}`;
        expectThat(same(listed.map(line).sort(), fixture.accounts.map(line).sort()), "each account, once");
        expectThat(new Set(listed.map(({ id }) => id)).size === listed.length, "ids are unique");
      }),
      testCase("covers every month from an account's first value to the current one", async (client) => {
        for (const { name, series } of await only(client, ALL)) {
          const first = fixture.accounts.find((account) => account.name === name)?.balances[0]?.month as Month;
          const months = series.map(({ month }) => month);
          expectThat(same(months, [...monthsInRange({ from: first, to: "2030-07" })]), `${name}: ascending, no gaps`);
        }
      }),
      testCase("carries a value forward and says so", async (client) => {
        const [cash] = (await only(client, ALL)).filter(({ name }) => name === "Conto & contanti");
        const got = cash?.series.map(({ month, balance, carried }) => `${month} ${balance} ${carried}`);
        expectThat(
          same(got, [
            "2030-02 120001 false",
            "2030-03 99999 false",
            "2030-04 99999 true",
            "2030-05 99999 true",
            "2030-06 99999 false",
            "2030-07 99999 true",
          ]),
          "a recorded month is not carried, the ones after it are",
        );
      }),
      testCase("keeps a closed account, at zero", async (client) => {
        const [closed] = (await only(client, { from: "2030-06", to: "2030-07" })).filter(
          (a) => a.name === "Old savings",
        );
        expectThat(
          closed?.series.length === 2 && closed.series.every(({ balance }) => balance === 0),
          "two zero months",
        );
      }),
      testCase("answers a range with exactly its months, balances and cost bases", async (client) => {
        const reference = assetsFixtureProvider(fixture);
        const plain = (list: readonly AssetAccount[]) =>
          list
            .map(({ name, series }) => ({
              name,
              series: series.map((m) => [m.month, m.balance, m.costBasis ?? null, m.carried]),
            }))
            .sort((a, b) => (a.name < b.name ? -1 : 1));
        for (const range of [
          ALL,
          // Between two recorded months: the earlier value is carried in.
          { from: "2030-04", to: "2030-05" },
          { from: "2029-10", to: "2030-01" },
          { from: "2030-08", to: "2031-08" },
        ]) {
          const want = plain((await reference.accounts(range)) as AssetAccount[]);
          expectThat(same(plain(await only(client, range)), want), `the accounts from ${range.from} to ${range.to}`);
        }
      }),
    ],
  };
};

export const assetBalancesConformance = suiteOf(FIXTURE);
/** For a provider that has only investments, all liquid: the same cases on accounts of that class. */
export const investmentBalancesConformance = suiteOf(INVESTMENTS);
