import { describe, expect, it } from "vitest";
import {
  expensesIngestConformance,
  type IngestFixture,
  type IngestProbe,
  runConformance,
  type StoredRow,
} from "../src/conformance/index.ts";
import {
  CONTRACTS,
  type ContractImplementation,
  checkRows,
  type ExpenseRow,
  ExpenseRowSchema,
  type ExpensesIngest,
  expensesIngest,
  IngestBatchSchema,
  type IngestResult,
  validatingClient,
} from "../src/index.ts";

type Batch = Parameters<ContractImplementation<ExpensesIngest>["ingest"]>[0];
type Event = { contractId: string; months?: string[] };
type State = { rows: StoredRow<ExpenseRow>[]; events: Event[] };
type Ingest = (batch: Batch, state: State) => IngestResult;

const month = (row: ExpenseRow) => row.date.slice(0, 7);

/** The simplest correct handler: rows in an array. `flaw` breaks it in one way. */
const handler =
  (flaw?: string): Ingest =>
  (batch, state) => {
    const names = new Map(state.rows.map(({ row }) => [row.category.toLowerCase(), row.category]));
    const { rows, rejected } = checkRows(batch, ExpenseRowSchema, month);
    const result = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
    const months = new Set<string>();
    for (const { externalId, ...row } of rows) {
      const key = row.category.toLowerCase();
      if (!names.has(key)) names.set(key, row.category);
      if (flaw !== "splits categories") row.category = names.get(key) as string;
      const found = state.rows.find(
        (s) =>
          (flaw === "mixes sources" ? s.source !== null : s.source === batch.source) && s.externalId === externalId,
      );
      if (!found) {
        state.rows.push({ source: batch.source, externalId, row });
        result.inserted++;
        months.add(month(row));
      } else if (JSON.stringify(found.row) === JSON.stringify(row) && flaw !== "always updates") result.unchanged++;
      else {
        if (flaw !== "forgets the old month") months.add(month(found.row));
        months.add(month(row));
        found.row = row;
        result.updated++;
      }
    }
    if (batch.mode === "snapshot" || flaw === "deletes on upsert") {
      const sent = new Set((flaw === "deletes rejected rows" ? rows : batch.rows).map((row) => row.externalId));
      const { scope } = flaw === "ignores the scope" ? {} : batch;
      state.rows = state.rows.filter((s) => {
        const own = s.source === batch.source || (flaw === "deletes rows entered by hand" && s.source === null);
        const inScope = !scope || (month(s.row) >= scope.from && month(s.row) <= scope.to);
        if (!own || !inScope || (s.externalId !== null && sent.has(s.externalId))) return true;
        result.deleted++;
        months.add(month(s.row));
        return false;
      });
    }
    if (months.size > 0 || flaw === "always emits")
      state.events.push({ contractId: "monthly-expenses@1", months: [...months] });
    return {
      ...result,
      rejected:
        flaw === "hides rejections"
          ? []
          : rejected.map((r) => ({ externalId: r.externalId, reason: `x:${r.problem}` })),
    };
  };

const probe =
  (ingest: Ingest, validate = true) =>
  ({ manual }: IngestFixture<ExpenseRow>): IngestProbe<ExpenseRow> => {
    const state: State = {
      rows: manual.map((row) => ({ source: null, externalId: null, row: { ...row } })),
      events: [],
    };
    const implementation = { ingest: (batch: Batch) => ingest(batch, state) };
    const client = validate
      ? validatingClient(expensesIngest, implementation, "reference")
      : { ingest: async (batch: Batch) => implementation.ingest(batch) };
    return {
      ...(client as Pick<IngestProbe<ExpenseRow>, "ingest">),
      stored: async () => structuredClone(state.rows),
      emitted: () => state.events,
    };
  };

const failures = async (factory: ReturnType<typeof probe>) =>
  (await runConformance(expensesIngestConformance, factory)).filter((r) => !r.ok).map((r) => r.name);

describe("expenses.ingest@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("expenses.ingest@1")).toBe(expensesIngest);
    expect(await failures(probe(handler()))).toEqual([]);
  });

  it.each<[string, RegExp]>([
    ["always updates", /comes twice/],
    ["always emits", /comes twice/],
    ["forgets the old month", /both its months/],
    ["deletes on upsert", /deletes nothing on upsert/],
    ["ignores the scope", /only within its scope/],
    ["mixes sources", /two sources apart/],
    ["deletes rows entered by hand", /entered by hand/],
    ["hides rejections", /rejects bad rows/],
    ["deletes rejected rows", /keeps the stored row/],
    ["splits categories", /matches a category/],
  ])("fails a provider that %s", async (flaw, name) => {
    expect((await failures(probe(handler(flaw)))).join("\n")).toMatch(name);
  });

  it("fails a client that does not check the envelope", async () => {
    const names = await failures(
      probe(() => ({ inserted: 0, updated: 0, unchanged: 0, deleted: 0, rejected: [] }), false),
    );
    expect(names.filter((name) => name.startsWith("refuses"))).toHaveLength(4);
  });
});

describe("checkRows", () => {
  const row = { date: "2030-03-01", precision: "day", amount: 1, category: " Food " };
  const batch = (rows: object[], scope?: { from: string; to: string }) =>
    IngestBatchSchema.parse({ source: "s:1", mode: "snapshot", scope, rows });

  it("parses the good rows and names each bad one's problem", () => {
    const rows = [
      { ...row, externalId: "a" },
      { ...row, externalId: "a" },
      { ...row, externalId: "b", amount: "1" },
      { ...row, externalId: "c", date: "2030-04-01" },
    ];
    expect(checkRows(batch(rows, { from: "2030-03", to: "2030-03" }), ExpenseRowSchema, month)).toEqual({
      rows: [{ ...row, category: "Food", externalId: "a" }],
      rejected: [
        { externalId: "a", problem: "duplicate" },
        { externalId: "b", problem: "invalid" },
        { externalId: "c", problem: "out_of_scope" },
      ],
    });
  });

  it("has no scope to leave when the snapshot is of the whole source", () => {
    expect(checkRows(batch([{ ...row, externalId: "a" }]), ExpenseRowSchema, month).rejected).toEqual([]);
  });
});
