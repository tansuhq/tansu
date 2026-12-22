import {
  type IncomeIngest,
  type IncomeRow,
  type IngestBatch,
  MAX_INGEST_ROWS,
  type MonthlyIncome,
  type SingleClient,
} from "@tansuhq/contracts";
import { type IngestProbe, incomeIngestConformance, monthlyIncomeConformance } from "@tansuhq/contracts/conformance";
import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import plugin from "../src/index.ts";
import { nameKey } from "../src/names.ts";

const dir = new URL("..", import.meta.url).pathname;
let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
});
afterEach(() => harness.close());

/** Stores a suite's entries as if the user had typed them. */
const seedSource = (name: string, kind: string) =>
  harness.sql.all(
    "INSERT INTO income_sources (name, name_key, kind) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
    name,
    nameKey(name),
    kind,
  );
const seedEntry = ({ month, source, amount }: Pick<IncomeRow, "month" | "source" | "amount">) =>
  harness.sql.all(
    "INSERT INTO income_entries (month, amount, source_id) SELECT ?, ?, id FROM income_sources WHERE name = ?",
    month,
    amount,
    source,
  );

const monthly = () => harness.provided("monthly-income@1") as SingleClient<MonthlyIncome>;
const client = () => harness.provided("income.ingest@1") as SingleClient<IncomeIngest>;
type Stored = IncomeRow & { connector: string | null; externalId: string | null };
const stored = () =>
  harness.sql.all(
    `SELECT connector, external_id AS externalId, month, amount, s.name AS source, s.kind
     FROM income_entries e JOIN income_sources s ON s.id = e.source_id`,
  ) as Stored[];
const probe = (): IngestProbe<IncomeRow> => ({
  ...client(),
  stored: async () => stored().map(({ connector, externalId, ...row }) => ({ source: connector, externalId, row })),
  emitted: () => harness.emitted,
});

// Rule 20: a provider passes its contracts' conformance suites.
describe("monthly-income@1 conformance", () => {
  for (const testCase of monthlyIncomeConformance.cases)
    it(testCase.name, async () => {
      const { today, sources, entries } = testCase.fixture;
      harness.clock.set(`${today}T12:00:00Z`);
      for (const { name, kind } of sources) seedSource(name, kind);
      for (const entry of entries) seedEntry(entry);
      await testCase.run(monthly());
    });
});
describe("income.ingest@1 conformance", () => {
  for (const testCase of incomeIngestConformance.cases)
    it(testCase.name, async () => {
      const { today, manual } = testCase.fixture;
      harness.clock.set(`${today}T12:00:00Z`);
      for (const row of manual) {
        seedSource(row.source, row.kind ?? "other");
        seedEntry(row);
      }
      await testCase.run(probe());
    });
});

it("starts without any source, and answers 600 empty months", async () => {
  expect(await monthly().sources()).toEqual([]);
  const months = await monthly().series({ from: "1981-01", to: "2030-12" });
  expect(months).toHaveLength(600);
  expect(months.every(({ total }) => total === 0)).toBe(true);
});

describe("ingestion beyond its suite", () => {
  const row = (i: number, more: Partial<IncomeRow> = {}) => ({
    externalId: `r${i}`,
    month: `2030-${String((i % 12) + 1).padStart(2, "0")}`,
    amount: 100 + i,
    source: `Payer ${i % 7}`,
    ...more,
  });
  const batch = (rows: IngestBatch<IncomeRow>["rows"], more: Partial<IngestBatch<IncomeRow>> = {}) => ({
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

  it("leaves nothing of a batch that fails half way, and announces nothing", async () => {
    await client().ingest(batch([row(1), row(2)]));
    const before = stored();
    harness.emitted.length = 0;
    harness.sql.exec(`CREATE TRIGGER income_refuse BEFORE DELETE ON income_entries
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(
      client().ingest(batch([row(1, { amount: 9 }), row(3, { source: "Never seen" })])),
    ).rejects.toMatchObject({ code: "provider_failed" });
    expect(stored()).toEqual(before);
    expect(harness.sql.all("SELECT 1 FROM income_sources WHERE name = 'Never seen'")).toEqual([]);
    expect(harness.emitted).toEqual([]);
  });

  it("gives every reason a text", async () => {
    const { rejected } = await client().ingest(
      batch([row(1), row(1), row(2, { amount: 0.5 }), row(3, { month: "2031-01" })], {
        scope: { from: "2030-01", to: "2030-12" },
      }),
    );
    const problems = ["duplicate", "invalid", "out_of_scope"];
    expect(rejected.map(({ reason }) => reason).sort()).toEqual(problems.map((problem) => `income:ingest.${problem}`));
    expect(Object.keys(en.ingest).sort()).toEqual(problems);
  });
});
