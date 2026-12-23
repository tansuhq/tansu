import {
  type AssetBalanceRow,
  type AssetBalances,
  type AssetBalancesIngest,
  type IngestBatch,
  isLiquidClass,
  MAX_INGEST_ROWS,
  type MultiClient,
  type SingleClient,
} from "@tansuhq/contracts";
import { assetBalancesIngestConformance, type IngestProbe } from "@tansuhq/contracts/conformance";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import { seed, start } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start({ now: "2030-12-15T12:00:00Z" });
});
afterEach(() => harness.close());

const client = () => harness.provided("asset-balances.ingest@1") as SingleClient<AssetBalancesIngest>;
type Stored = Omit<AssetBalanceRow, "liquid"> & { liquid: number; connector: string | null; externalId: string | null };
const stored = () =>
  harness.sql.all(
    `SELECT connector, external_id AS externalId, a.name AS account, a.class, a.liquid, month, balance,
            cost_basis AS costBasis
     FROM net_worth_balances b JOIN net_worth_accounts a ON a.id = b.account_id`,
  ) as Stored[];
const probe = (): IngestProbe<AssetBalanceRow> => ({
  ...client(),
  stored: async () =>
    stored().map(({ connector, externalId, liquid, ...row }) => ({
      source: connector,
      externalId,
      row: { ...row, liquid: liquid === 1 },
    })),
  emitted: () => harness.emitted,
});
const byHand = (rows: readonly AssetBalanceRow[]) =>
  seed(
    harness,
    rows.map(({ account, class: assetClass, liquid = isLiquidClass(assetClass), ...balance }) => ({
      name: account,
      class: assetClass,
      liquid,
      balances: [balance],
    })),
  );

// Rule 20: a provider passes its contracts' conformance suites.
describe("asset-balances.ingest@1 conformance", () => {
  for (const testCase of assetBalancesIngestConformance.cases)
    it(testCase.name, async () => {
      const { today, manual } = testCase.fixture;
      harness.clock.set(`${today}T12:00:00Z`);
      byHand(manual);
      await testCase.run(probe());
    });
});

describe("ingestion beyond its suite", () => {
  const row = (i: number, more: Partial<AssetBalanceRow> = {}) => ({
    externalId: `r${i}`,
    month: `2030-${String((i % 12) + 1).padStart(2, "0")}`,
    balance: 100 + i,
    account: `Account ${i % 7}`,
    class: "cash" as const,
    ...more,
  });
  const batch = (rows: IngestBatch<AssetBalanceRow>["rows"], more: Partial<IngestBatch<AssetBalanceRow>> = {}) => ({
    source: "sheet:home",
    mode: "snapshot" as const,
    rows,
    ...more,
  });

  it("applies the largest batch, and its whole replacement", async () => {
    const full = Array.from({ length: MAX_INGEST_ROWS }, (_, i) => row(i));
    expect(await client().ingest(batch(full))).toMatchObject({ inserted: MAX_INGEST_ROWS, rejected: [] });
    expect(harness.emitted).toHaveLength(1);
    const renamed = full.map((each) => ({ ...each, externalId: `new-${each.externalId}` }));
    expect(await client().ingest(batch(renamed))).toMatchObject({
      inserted: MAX_INGEST_ROWS,
      deleted: MAX_INGEST_ROWS,
    });
  });

  it("does not replace a balance entered by hand, which goes on counting", async () => {
    byHand([{ account: "Conto", class: "cash", month: "2030-12", balance: 5 }]);
    await client().ingest(batch([row(1, { account: "Conto", month: "2030-12", balance: 9 })]));
    expect(stored()).toHaveLength(2);
    const assets = harness.provided("asset-balances@1") as MultiClient<AssetBalances>;
    const [answer] = await assets.accounts({ from: "2030-12", to: "2030-12" });
    expect(answer?.result[0]?.series).toEqual([{ month: "2030-12", balance: 5, carried: false }]);
  });

  it("sees a cost basis come, change and go", async () => {
    for (const costBasis of [undefined, 5, 6, undefined] as const) {
      harness.emitted.length = 0;
      await client().ingest(batch([row(1, costBasis === undefined ? {} : { costBasis })]));
      expect(stored()).toMatchObject([{ costBasis: costBasis ?? null }]);
      expect(harness.emitted).toEqual([{ contractId: "asset-balances@1", months: ["2030-02"] }]);
    }
  });

  it("leaves nothing of a batch that fails half way, and announces nothing", async () => {
    await client().ingest(batch([row(1), row(2)]));
    const before = stored();
    harness.emitted.length = 0;
    harness.sql.exec(`CREATE TRIGGER net_worth_refuse BEFORE DELETE ON net_worth_balances
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(
      client().ingest(batch([row(1, { balance: 9 }), row(3, { account: "Never seen" })])),
    ).rejects.toMatchObject({ code: "provider_failed" });
    expect(stored()).toEqual(before);
    expect(harness.sql.all("SELECT 1 FROM net_worth_accounts WHERE name = 'Never seen'")).toEqual([]);
    expect(harness.emitted).toEqual([]);
  });

  it("gives every reason a text", async () => {
    const { rejected } = await client().ingest(
      batch([row(1), row(1), row(2, { balance: 0.5 }), row(3, { month: "2031-01" })], {
        scope: { from: "2030-01", to: "2030-12" },
      }),
    );
    const problems = ["duplicate", "invalid", "out_of_scope"];
    expect(rejected.map(({ reason }) => reason).sort()).toEqual(
      problems.map((problem) => `net-worth:ingest.${problem}`),
    );
    expect(Object.keys(en.ingest).sort()).toEqual(problems);
  });
});
