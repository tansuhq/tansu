import {
  type DebtScheduleRow,
  type DebtsIngest,
  type IngestBatch,
  type Liabilities,
  type Liability,
  MAX_INGEST_ROWS,
  type MultiClient,
  type SingleClient,
} from "@tansuhq/contracts";
import { debtsIngestConformance, type IngestProbe } from "@tansuhq/contracts/conformance";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import { seed, start } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start({ now: "2030-12-15T12:00:00Z" });
});
afterEach(() => harness.close());

const client = () => harness.provided("debts.ingest@1") as SingleClient<DebtsIngest>;
type Stored = DebtScheduleRow & { connector: string | null; externalId: string | null };
const stored = () =>
  harness.sql.all(
    `SELECT connector, external_id AS externalId, l.name AS liability, l.kind, month, balance, payment, interest
     FROM debts_balances b JOIN debts_liabilities l ON l.id = b.liability_id`,
  ) as Stored[];
const probe = (): IngestProbe<DebtScheduleRow> => ({
  ...client(),
  stored: async () => stored().map(({ connector, externalId, ...row }) => ({ source: connector, externalId, row })),
  emitted: () => harness.emitted,
});
const byHand = (rows: readonly DebtScheduleRow[]) =>
  seed(
    harness,
    rows.map(({ liability, kind, ...month }) => ({ name: liability, kind, schedule: [month] })),
  );
const listed = async (from: string, to: string): Promise<Liability[]> =>
  (await (harness.provided("liabilities@1") as MultiClient<Liabilities>).list({ from, to })).flatMap(
    ({ result }) => result,
  );

// Rule 20: a provider passes its contracts' conformance suites.
describe("debts.ingest@1 conformance", () => {
  for (const testCase of debtsIngestConformance.cases)
    it(testCase.name, async () => {
      const { today, manual } = testCase.fixture;
      harness.clock.set(`${today}T12:00:00Z`);
      byHand(manual);
      await testCase.run(probe());
    });
});

describe("ingestion beyond its suite", () => {
  const row = (i: number, more: Partial<DebtScheduleRow> = {}) => ({
    externalId: `r${i}`,
    month: `2030-${String((i % 12) + 1).padStart(2, "0")}`,
    balance: 100 + i,
    liability: `Debt ${i % 7}`,
    kind: "loan" as const,
    ...more,
  });
  const batch = (rows: IngestBatch<DebtScheduleRow>["rows"], more: Partial<IngestBatch<DebtScheduleRow>> = {}) => ({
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
    byHand([{ liability: "Card", kind: "credit", month: "2030-12", balance: 5 }]);
    await client().ingest(batch([row(1, { liability: "Card", month: "2030-12", balance: 9 })]));
    expect(stored()).toHaveLength(2);
    expect(await listed("2030-12", "2030-12")).toMatchObject([{ schedule: [{ month: "2030-12", balance: 5 }] }]);
  });

  it("goes over the terms of a debt that has its own, month by month", async () => {
    harness.clock.set("2030-02-15T12:00:00Z");
    harness.sql.all(
      `INSERT INTO debts_liabilities (name, name_key, kind, principal, rate, instalments, first_month)
       VALUES ('Van', 'van', 'loan', 90000, 0, 3, '2030-02')`,
    );
    const months = async () =>
      (await listed("2030-01", "2030-12")).map(({ kind, schedule }) => [
        kind,
        ...schedule.map(({ month, balance, payment }) => `${month} ${balance} ${payment}`),
      ]);
    const planned = ["loan", "2030-01 90000 0", "2030-02 60000 30000", "2030-03 30000 30000", "2030-04 0 30000"];
    expect(await months()).toEqual([planned]);
    await client().ingest(batch([row(1, { liability: "van", kind: "other", month: "2030-02", balance: 50_000 })]));
    expect(await months()).toEqual([
      ["loan", "2030-01 90000 0", "2030-02 50000 40000", "2030-03 25000 25000", "2030-04 0 25000"],
    ]);
    // Without the record, the terms are back.
    await client().ingest(batch([]));
    expect(await months()).toEqual([planned]);
  });

  it("sees a payment and an interest come, change and go", async () => {
    for (const more of [{}, { payment: 5 }, { payment: 6, interest: 1 }, { interest: 2 }, {}]) {
      harness.emitted.length = 0;
      await client().ingest(batch([row(1, more)]));
      expect(stored()).toMatchObject([{ payment: null, interest: null, ...more }]);
      expect(harness.emitted).toEqual([{ contractId: "liabilities@1", months: ["2030-02"] }]);
    }
  });

  it("leaves nothing of a batch that fails half way, and announces nothing", async () => {
    await client().ingest(batch([row(1), row(2)]));
    const before = stored();
    harness.emitted.length = 0;
    harness.sql.exec(`CREATE TRIGGER debts_refuse BEFORE DELETE ON debts_balances
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(
      client().ingest(batch([row(1, { balance: 9 }), row(3, { liability: "Never seen" })])),
    ).rejects.toMatchObject({ code: "provider_failed" });
    expect(stored()).toEqual(before);
    expect(harness.sql.all("SELECT 1 FROM debts_liabilities WHERE name = 'Never seen'")).toEqual([]);
    expect(harness.emitted).toEqual([]);
  });

  it("gives every reason a text", async () => {
    const { rejected } = await client().ingest(
      batch([row(1), row(1), row(2, { balance: 0.5 }), row(3, { month: "2031-01" })], {
        scope: { from: "2030-01", to: "2030-12" },
      }),
    );
    const problems = ["duplicate", "invalid", "out_of_scope"];
    expect(rejected.map(({ reason }) => reason).sort()).toEqual(problems.map((problem) => `debts:ingest.${problem}`));
    expect(Object.keys(en.ingest).sort()).toEqual(problems);
  });
});
