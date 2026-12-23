import {
  type IngestBatch,
  type InvestmentRow,
  type InvestmentsIngest,
  MAX_INGEST_ROWS,
  type SingleClient,
} from "@tansuhq/contracts";
import { type IngestProbe, investmentsIngestConformance } from "@tansuhq/contracts/conformance";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import { caller, start } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start({ now: "2030-12-15T12:00:00Z" });
});
afterEach(() => harness.close());

const { send, rows } = caller(() => harness);
const client = () => harness.provided("investments.ingest@1") as SingleClient<InvestmentsIngest>;
type Stored = {
  connector: string | null;
  externalId: string | null;
  symbol: string;
  exchange: string | null;
  isin: string | null;
} & Omit<InvestmentRow, "instrument"> & { fees: number };
const stored = () =>
  harness.sql.all(
    `SELECT connector, external_id AS externalId, symbol, exchange, isin, date, kind, quantity, amount, fees
     FROM investments_transactions t JOIN investments_instruments i ON i.id = t.instrument_id ORDER BY t.id`,
  ) as Stored[];
const probe = (): IngestProbe<InvestmentRow> => ({
  ...client(),
  stored: async () =>
    stored().map(({ connector, externalId, symbol, exchange, isin, fees, ...row }) => ({
      ...{ source: connector, externalId },
      row: {
        ...row,
        ...(fees > 0 ? { fees } : {}),
        instrument: { symbol, ...(exchange && { exchange }), ...(isin && { isin }) },
      },
    })),
  emitted: () => harness.emitted,
});
/** Stores rows as if the user had typed them. */
function byHand(all: readonly InvestmentRow[]) {
  for (const { instrument, date, kind, quantity, amount, fees = 0 } of all) {
    const { symbol, exchange = null, isin = null } = instrument;
    harness.sql.all(
      "INSERT INTO investments_instruments (name, symbol, exchange, isin) VALUES (?1, ?1, ?2, ?3) ON CONFLICT DO NOTHING",
      symbol,
      exchange,
      isin,
    );
    harness.sql.all(
      `INSERT INTO investments_transactions (instrument_id, date, kind, quantity, amount, fees)
       SELECT id, ?, ?, ?, ?, ? FROM investments_instruments WHERE symbol = ? AND exchange IS ?`,
      ...[date, kind, quantity, amount, fees, symbol, exchange],
    );
  }
}

// Rule 20: a provider passes its contracts' conformance suites.
describe("investments.ingest@1 conformance", () => {
  for (const testCase of investmentsIngestConformance.cases)
    it(testCase.name, async () => {
      const { today, manual } = testCase.fixture;
      harness.clock.set(`${today}T12:00:00Z`);
      byHand(manual);
      await testCase.run(probe());
    });
});

describe("ingestion beyond its suite", () => {
  const world = { symbol: "TNSW", exchange: "XETR" };
  const row = (i: number, more: Partial<InvestmentRow> = {}) => ({
    externalId: `r${i}`,
    date: `2030-${String((i % 12) + 1).padStart(2, "0")}-05`,
    instrument: { symbol: `T${i % 7}` },
    kind: "buy" as const,
    quantity: 1 + i,
    amount: 100 * (1 + i),
    ...more,
  });
  const batch = (all: IngestBatch<InvestmentRow>["rows"], more: Partial<IngestBatch<InvestmentRow>> = {}) => ({
    source: "csv:broker",
    mode: "snapshot" as const,
    rows: all,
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
    expect(await rows("/instruments")).toHaveLength(7);
  });

  it("counts trades by their day, whatever order the batch has them in", async () => {
    const trade = { instrument: world, amount: 1_000 };
    await client().ingest(
      batch([
        row(1, { ...trade, date: "2030-03-05", kind: "sell", quantity: 4 }),
        row(2, { ...trade, date: "2030-02-05", kind: "buy", quantity: 10 }),
      ]),
    );
    expect(await rows("/holdings")).toMatchObject([{ name: "TNSW", units: 6, cost: 600, note: null }]);
  });

  it("keeps a sale of units nobody bought, says so, and is content once the purchase comes", async () => {
    const sale = row(1, { instrument: world, kind: "sell", quantity: 4 });
    expect(await client().ingest(batch([sale]))).toMatchObject({ inserted: 1, rejected: [] });
    expect(await rows("/holdings")).toMatchObject([{ units: 0, note: "oversold" }]);
    // The user can still sell what is there.
    const mine = { instrumentId: 1, date: "2030-04-01", quantity: 2, amount: 100 };
    expect((await send("/transactions", "POST", { ...mine, kind: "buy" })).status).toBe(201);
    expect((await send("/transactions", "POST", { ...mine, kind: "sell" })).status).toBe(201);
    await client().ingest(batch([sale, row(2, { instrument: world, date: "2030-01-05", quantity: 9 })]));
    expect(await rows("/holdings")).toMatchObject([{ units: 5, note: null }]);
  });

  it("does not count a transaction dated ahead until its day", async () => {
    await client().ingest(batch([row(1, { date: "2031-01-10" })]));
    expect(await rows("/holdings")).toEqual([]);
    harness.clock.set("2031-01-10T12:00:00Z");
    expect(await rows("/holdings")).toHaveLength(1);
  });

  it("leaves nothing of a batch that fails half way, and announces nothing", async () => {
    await client().ingest(batch([row(1), row(2)]));
    const before = stored();
    harness.emitted.length = 0;
    harness.sql.exec(`CREATE TRIGGER investments_refuse BEFORE DELETE ON investments_transactions
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(client().ingest(batch([row(1, { amount: 9 }), row(3, { instrument: world })]))).rejects.toMatchObject({
      code: "provider_failed",
    });
    expect(stored()).toEqual(before);
    expect(await rows("/instruments")).toHaveLength(2);
    expect(harness.emitted).toEqual([]);
  });

  it("gives every reason a text", async () => {
    const { rejected } = await client().ingest(
      batch([row(1), row(1), row(2, { amount: 0.5 }), row(3, { date: "2031-01-02" })], {
        scope: { from: "2030-01", to: "2030-12" },
      }),
    );
    const problems = ["duplicate", "invalid", "out_of_scope"];
    expect(rejected.map(({ reason }) => reason).sort()).toEqual(
      problems.map((problem) => `investments:ingest.${problem}`),
    );
    expect(Object.keys(en.ingest).sort()).toEqual(problems);
  });
});
