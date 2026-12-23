import type { AssetBalanceRow } from "../assets.ts";
import { type IngestFixture, type IngestProbe, ingestionCases, releaseIntoTakenPlaces } from "./ingestion.ts";
import { type ConformanceSuite, expectThat } from "./suite.ts";

// Every row says whether it is liquid, which a stored row gives back as its account's.
const cash: AssetBalanceRow = { account: "Conto", class: "cash", liquid: true, month: "2030-03", balance: 50_001 };
const fund: AssetBalanceRow = {
  account: "Città fund",
  class: "investments",
  liquid: false,
  month: "2030-03",
  balance: 90_000,
  costBasis: 80_000,
};

export const assetBalancesIngestConformance: ConformanceSuite<
  IngestFixture<AssetBalanceRow>,
  IngestProbe<AssetBalanceRow>
> = {
  contractId: "asset-balances.ingest@1",
  cases: [
    ...ingestionCases<AssetBalanceRow>({
      today: "2030-07-15",
      monthOf: (row) => row.month,
      rows: [cash, fund, { ...cash, month: "2030-04", balance: 0 }, { ...fund, month: "2030-06", costBasis: 81_000 }],
      changed: { ...cash, month: "2030-05", balance: 51_000 },
      invalid: [
        { ...cash, balance: -1 },
        { ...cash, balance: 10.5 },
        { ...fund, costBasis: -1 },
        { ...cash, month: "2030-13" },
        { ...cash, account: "  " },
        { ...cash, class: "crypto" },
        { ...cash, liquid: "yes" },
        { account: "Conto", month: "2030-03", balance: 1 },
      ],
    }),
    releaseIntoTakenPlaces("2030-07-15", {
      byHand: cash,
      taken: { ...cash, balance: 1 },
      first: { ...fund, balance: 2 },
      later: fund,
    }),
    {
      name: "matches an account by name, ignoring case and outer spaces, and leaves its class alone",
      fixture: { today: "2030-07-15", manual: [cash] },
      async run(probe) {
        const names = ["CONTO", " conto ", "Shed", "shed"];
        const batch = {
          source: "suite:one",
          mode: "upsert" as const,
          rows: names.map((account, i) => ({
            ...cash,
            account,
            class: "other" as const,
            liquid: false,
            month: `2030-0${i + 1}`,
            externalId: `r${i + 1}`,
          })),
        };
        await probe.ingest(batch);
        const stored = (await probe.stored()).filter((s) => s.source !== null);
        stored.sort((a, b) => ((a.externalId as string) < (b.externalId as string) ? -1 : 1));
        const got = stored.map(({ row }) => `${row.account} ${row.class} ${row.liquid}`).join("|");
        expectThat(
          got === "Conto cash true|Conto cash true|Shed other false|Shed other false",
          "one account per name, spelled as first written, as first described",
        );
        expectThat((await probe.ingest(batch)).unchanged === 4, "another spelling of the same name changes nothing");
      },
    },
    {
      name: "makes a new account liquid by its class when the row does not say",
      fixture: { today: "2030-07-15", manual: [] },
      async run(probe) {
        const classes = ["cash", "investments", "pension", "property", "vehicle", "other"] as const;
        await probe.ingest({
          source: "suite:one",
          mode: "upsert",
          rows: classes.map((each) => ({
            account: `The ${each}`,
            class: each,
            month: "2030-03",
            balance: 1,
            externalId: each,
          })),
        });
        const liquid = (await probe.stored()).filter(({ row }) => row.liquid).map(({ row }) => row.class);
        expectThat(liquid.sort().join() === "cash,investments", "only cash and investments are");
      },
    },
  ],
};
