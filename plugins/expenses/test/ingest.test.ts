import {
  type ExpenseRow,
  type ExpensesIngest,
  type IngestBatch,
  MAX_INGEST_ROWS,
  type SingleClient,
} from "@tansuhq/contracts";
import { expensesIngestConformance, type IngestProbe } from "@tansuhq/contracts/conformance";
import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;

let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
});
afterEach(() => harness.close());

type StoredLine = ExpenseRow & { source: string | null; externalId: string | null };
const stored = () =>
  harness.sql.all(
    `SELECT source, external_id AS externalId, date, precision, amount, c.name AS category, merchant, description
     FROM expenses_transactions t JOIN expenses_categories c ON c.id = t.category_id`,
  ) as StoredLine[];
const client = () => harness.provided("expenses.ingest@1") as SingleClient<ExpensesIngest>;
const probe = (): IngestProbe<ExpenseRow> => ({
  ...client(),
  stored: async () => stored().map(({ source, externalId, ...row }) => ({ source, externalId, row })),
  // The two contracts are announced together: one is enough to count batches.
  emitted: () => harness.emitted.filter((event) => event.contractId === "monthly-expenses@1"),
});
const send = (path: string, method: string, body: unknown) =>
  harness.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("expenses.ingest@1 conformance", () => {
  for (const testCase of expensesIngestConformance.cases)
    it(testCase.name, async () => {
      const { today, manual } = testCase.fixture;
      harness.clock.set(`${today}T12:00:00Z`);
      for (const { category, ...row } of manual) {
        harness.sql.all(
          "INSERT INTO expenses_categories (name, name_key) VALUES (?, ?) ON CONFLICT DO NOTHING",
          category,
          category.toLowerCase(),
        );
        harness.sql.all(
          `INSERT INTO expenses_transactions (date, precision, amount, category_id, merchant, description)
           SELECT ?, ?, ?, id, ?, ? FROM expenses_categories WHERE name = ?`,
          row.date,
          row.precision,
          row.amount,
          row.merchant ?? null,
          row.description ?? null,
          category,
        );
      }
      await testCase.run(probe());
    });
});

describe("ingestion beyond its suite", () => {
  const row = (i: number, more: Partial<ExpenseRow> = {}) => ({
    externalId: `r${i}`,
    date: `2030-${String((i % 12) + 1).padStart(2, "0")}-05`,
    precision: "day" as const,
    amount: 100 + i,
    category: `Kind ${i % 7}`,
    ...more,
  });
  const batch = (rows: IngestBatch<ExpenseRow>["rows"], more: Partial<IngestBatch<ExpenseRow>> = {}) => ({
    source: "sheet:home",
    mode: "snapshot" as const,
    rows,
    ...more,
  });

  it("applies the largest batch, and its whole replacement", async () => {
    const full = Array.from({ length: MAX_INGEST_ROWS }, (_, i) => row(i));
    expect(await client().ingest(batch(full))).toMatchObject({ inserted: MAX_INGEST_ROWS, rejected: [] });
    expect(harness.emitted).toHaveLength(2);
    const replaced = await client().ingest(
      batch(full.map((each) => ({ ...each, externalId: `new-${each.externalId}` }))),
    );
    expect(replaced).toMatchObject({ inserted: MAX_INGEST_ROWS, deleted: MAX_INGEST_ROWS });
    const changed = await client().ingest(
      batch(full.map((each) => ({ ...each, externalId: `new-${each.externalId}`, amount: 1 }))),
    );
    expect(changed).toMatchObject({ updated: MAX_INGEST_ROWS });
  });

  it("leaves nothing of a batch that fails half way, and announces nothing", async () => {
    await client().ingest(batch([row(1), row(2)]));
    const before = stored();
    harness.emitted.length = 0;
    harness.sql.exec(`CREATE TRIGGER expenses_refuse BEFORE DELETE ON expenses_transactions
      BEGIN SELECT RAISE(ABORT, 'refused'); END;`);
    await expect(
      client().ingest(batch([row(1, { amount: 9 }), row(3, { category: "Never seen" })])),
    ).rejects.toMatchObject({ code: "provider_failed" });
    expect(stored()).toEqual(before);
    expect(harness.sql.all("SELECT 1 FROM expenses_categories WHERE name = 'Never seen'")).toEqual([]);
    expect(harness.emitted).toEqual([]);
  });

  it("puts a row in a starter category when the name matches", async () => {
    await client().ingest(batch([row(1, { category: " groceries " })]));
    expect(stored()[0]?.category).toBe("Groceries");
    expect(harness.sql.all("SELECT 1 FROM expenses_categories")).toHaveLength(12);
  });

  it("gives every reason a text", async () => {
    const { rejected } = await client().ingest(
      batch([row(1), row(1), row(2, { amount: 0.5 }), row(3, { date: "2031-01-01" })], {
        scope: { from: "2030-01", to: "2030-12" },
      }),
    );
    expect(rejected.map(({ reason }) => reason).sort()).toEqual(
      ["duplicate", "invalid", "out_of_scope"].map((problem) => `expenses:ingest.${problem}`),
    );
    expect(Object.keys(en.ingest).sort()).toEqual(["duplicate", "invalid", "out_of_scope"]);
  });

  it("writes rows the user can move to another category but not edit", async () => {
    await client().ingest(batch([row(1)]));
    const [line] = harness.sql.all("SELECT id, version, category_id FROM expenses_transactions") as {
      id: number;
      version: number;
      category_id: number;
    }[];
    expect((await send("/transactions", "DELETE", { id: line?.id, version: line?.version })).status).toBe(409);
    expect((await send("/categories", "DELETE", { id: line?.category_id, version: 1, moveTo: 1 })).status).toBe(200);
    expect(stored()[0]?.category).toBe("Housing");
  });
});
