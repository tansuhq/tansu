import { describe, expect, it } from "vitest";
import {
  assetBalancesConformance,
  assetBalancesIngestConformance,
  assetsFixtureProvider,
  liabilitiesFixtureProvider,
  type NetWorthFixture,
  netWorthSeriesConformance,
  runConformance,
} from "../src/conformance/index.ts";
import {
  type AssetAccount,
  type AssetBalanceRow,
  AssetBalanceRowSchema,
  type AssetBalances,
  type AssetMonth,
  assetBalances,
  assetBalancesIngest,
  CONTRACTS,
  type ContractImplementation,
  isLiquidClass,
  type Liability,
  type MultiClient,
  monthsInRange,
  type NetWorthMonth,
  type NetWorthSeries,
  netWorthSeries,
  type SingleClient,
  validatingClient,
} from "../src/index.ts";
import { FLAWS, handler, type Ingest, probe, RELEASE_FLAWS, type RowType, releaser } from "./ingest-reference.ts";

const failed = (results: { name: string; ok: boolean }[]) =>
  results
    .filter(({ ok }) => !ok)
    .map(({ name }) => name)
    .join("\n");

type Assets = ContractImplementation<AssetBalances>;
const listing = async (alter: (good: Assets) => Assets = (good) => good) =>
  failed(
    await runConformance(
      assetBalancesConformance,
      (fixture) =>
        validatingClient(
          assetBalances,
          alter(assetsFixtureProvider(fixture)),
          "reference",
        ) as unknown as MultiClient<AssetBalances>,
    ),
  );

describe("asset-balances@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("asset-balances@1")).toBe(assetBalances);
    expect(await listing()).toBe("");
  });

  const each =
    (change: (account: AssetAccount) => AssetAccount) =>
    (good: Assets): Assets => ({
      accounts: async (range) => ((await good.accounts(range)) as AssetAccount[]).map(change),
    });
  const months = (change: (month: AssetMonth, i: number) => AssetMonth) =>
    each((account) => ({ ...account, series: account.series.map(change) }));
  const recordedOnly = (account: AssetAccount) => account.series.filter((m, i) => i === 0 || !m.carried);

  it.each<[string, (good: Assets) => Assets, RegExp]>([
    ["calls everything liquid", each((a) => ({ ...a, liquid: true })), /whether it is liquid/],
    ["gives every account one id", each((a) => ({ ...a, id: "x" })), /each account once/],
    ["leaves unrecorded months out", each((a) => ({ ...a, series: recordedOnly(a) })), /every month/],
    ["never says a value is carried", months((m) => ({ ...m, carried: false })), /says so/],
    ["counts an unrecorded month as zero", months((m) => (m.carried ? { ...m, balance: 0 } : m)), /carries a value/],
    [
      "drops closed accounts",
      (g) => ({
        accounts: async (r) => ((await g.accounts(r)) as AssetAccount[]).filter((a) => a.series.at(-1)?.balance !== 0),
      }),
      /closed account/,
    ],
    ["forgets the cost basis", months(({ costBasis: _, ...m }) => m), /cost bases/],
    ["forgets what came before the range", months((m, i) => (i ? m : { ...m, carried: false })), /exactly its months/],
    ["ignores the range", (g) => ({ accounts: () => g.accounts({ from: "2020-01", to: "2040-12" }) }), /exactly its/],
    [
      "goes past the current month",
      each((a) => ({ ...a, series: [...a.series, { month: "2030-08", balance: 1, carried: true }] })),
      /to the current one/,
    ],
    ["is not deterministic", months((m) => ({ ...m, balance: Math.floor(Math.random() * 1e6) })), /same input/],
  ])("fails a provider that %s", async (_, alter, name) => {
    expect(await listing(alter)).toMatch(name);
  });

  it("fails a provider that makes up an account, and a client that does not validate", async () => {
    const account = { id: "x", name: "x", class: "cash", liquid: true, series: [] };
    const lenient = { accounts: async () => [{ provider: "x", result: [account] }] } as never;
    const names = failed(await runConformance(assetBalancesConformance, () => lenient)).split("\n");
    expect(names.filter((name) => name.startsWith("rejects"))).toHaveLength(4);
    expect(names).toContain("answers an empty store with no accounts");
  });

  it("answers nothing for an account whose first value is ahead", async () => {
    const balances = [{ month: "2030-09", balance: 1 }];
    const ahead = assetsFixtureProvider({
      today: "2030-07-15",
      accounts: [{ name: "Later", class: "cash", liquid: true, balances }],
    });
    expect(await ahead.accounts({ from: "2030-01", to: "2030-12" })).toEqual([]);
  });
});

type NetWorth = ContractImplementation<NetWorthSeries>;

/** The simplest provider of `net-worth-series@1`: it adds up the fixture providers' answers. */
function reference({ today, own, others, liabilities }: NetWorthFixture, asked = { assets: 2, debts: true }): NetWorth {
  return {
    async series(range) {
      const lists = [own, others].slice(0, asked.assets).map((accounts) => assetsFixtureProvider({ today, accounts }));
      const accounts = (await Promise.all(lists.map((p) => p.accounts(range)))).flat() as AssetAccount[];
      const debts = asked.debts
        ? ((await liabilitiesFixtureProvider({ today, liabilities }).list(range)) as Liability[])
        : [];
      return [...monthsInRange(range)].flatMap((month): NetWorthMonth[] => {
        const held = accounts.flatMap((a) =>
          a.series.filter((m) => m.month === month).map((m) => ({ class: a.class, amount: m.balance })),
        );
        const owed = debts.flatMap((l) => l.schedule.filter((m) => m.month === month && !m.projected));
        if (held.length + owed.length === 0) return [];
        const sums = new Map<AssetAccount["class"], number>();
        for (const each of held) sums.set(each.class, (sums.get(each.class) ?? 0) + each.amount);
        const assets = held.reduce((sum, { amount }) => sum + amount, 0);
        const total = owed.reduce((sum, { balance }) => sum + balance, 0);
        const byClass = [...sums].map(([name, amount]) => ({ class: name, amount }));
        return [{ month, assets, liabilities: total, netWorth: assets - total, byClass }];
      });
    },
  };
}
const summing = async (provider: (fixture: NetWorthFixture) => NetWorth) =>
  failed(
    await runConformance(
      netWorthSeriesConformance,
      (fixture) =>
        validatingClient(netWorthSeries, provider(fixture), "reference") as unknown as SingleClient<NetWorthSeries>,
    ),
  );

describe("net-worth-series@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("net-worth-series@1")).toBe(netWorthSeries);
    expect(await summing(reference)).toBe("");
  });

  const rows = (change: (row: NetWorthMonth) => NetWorthMonth) => (fixture: NetWorthFixture) => ({
    series: async (range: Parameters<NetWorth["series"]>[0]) =>
      ((await reference(fixture).series(range)) as NetWorthMonth[]).map(change),
  });

  it.each<[string, (fixture: NetWorthFixture) => NetWorth, RegExp]>([
    ["sees only its own accounts", (f) => reference(f, { assets: 1, debts: true }), /every provider's assets/],
    ["ignores the debts", (f) => reference(f, { assets: 2, debts: false }), /assets and liabilities/],
    ["stops at zero", rows((r) => ({ ...r, netWorth: Math.max(0, r.netWorth) })), /below zero/],
    ["loses a class", rows((r) => ({ ...r, byClass: r.byClass.slice(1) })), /by class/],
    ["calls everything cash", rows((r) => ({ ...r, byClass: [{ class: "cash", amount: r.assets }] })), /by class/],
    [
      "starts at the range's first month",
      (f) => ({
        series: async (range) => [
          { month: range.from, assets: 0, liabilities: 0, netWorth: 0, byClass: [] },
          ...(await reference(f).series(range)),
        ],
      }),
      /from the first month/,
    ],
  ])("fails a provider that %s", async (_, provider, name) => {
    expect(await summing(provider)).toMatch(name);
  });
});

const ASSETS: RowType<AssetBalanceRow> = {
  schema: AssetBalanceRowSchema,
  month: (row) => row.month,
  settle: (row, rows) => {
    const found = rows.find((r) => r.account.toLowerCase() === row.account.toLowerCase()) ?? row;
    const liquid = found.liquid ?? isLiquidClass(found.class);
    return { ...row, account: found.account, class: found.class, liquid };
  },
  changes: "asset-balances@1",
};

const ingesting = async (ingest: Ingest<AssetBalanceRow>) =>
  failed(await runConformance(assetBalancesIngestConformance, probe(assetBalancesIngest, ingest)));

describe("asset-balances.ingest@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("asset-balances.ingest@1")).toBe(assetBalancesIngest);
    expect(await ingesting(handler(ASSETS))).toBe("");
  });

  it.each(RELEASE_FLAWS)("fails a provider whose release %s", async (flaw, name) => {
    const factory = probe(assetBalancesIngest, handler(ASSETS), true, releaser(flaw));
    expect(failed(await runConformance(assetBalancesIngestConformance, factory))).toMatch(name);
  });

  it.each([...FLAWS, ["splits names", /matches an account/] as const])(
    "fails a provider that %s",
    async (flaw, name) => {
      expect(await ingesting(handler(ASSETS, flaw))).toMatch(name);
    },
  );

  it.each<[string, (row: AssetBalanceRow) => Partial<AssetBalanceRow>, RegExp]>([
    ["lets a row change an account's class", (row) => ({ class: row.class }), /leaves its class alone/],
    ["makes every new account liquid", () => ({ liquid: true }), /liquid by its class/],
  ])("fails a provider that %s", async (_, wrong, name) => {
    const settle: typeof ASSETS.settle = (row, rows) => ({ ...ASSETS.settle(row, rows), ...wrong(row) });
    expect(await ingesting(handler({ ...ASSETS, settle }))).toMatch(name);
  });
});
