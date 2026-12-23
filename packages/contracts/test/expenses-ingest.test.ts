import { describe, expect, it } from "vitest";
import { expensesIngestConformance, runConformance } from "../src/conformance/index.ts";
import {
  CONTRACTS,
  checkRows,
  type ExpenseRow,
  ExpenseRowSchema,
  expensesIngest,
  IngestBatchSchema,
} from "../src/index.ts";
import { FLAWS, handler, type Ingest, probe, type RowType } from "./ingest-reference.ts";

const month = (row: ExpenseRow) => row.date.slice(0, 7);
const EXPENSES: RowType<ExpenseRow> = {
  schema: ExpenseRowSchema,
  month,
  settle: (row, rows) => {
    const same = rows.find(({ category }) => category.toLowerCase() === row.category.toLowerCase());
    return { ...row, category: same?.category ?? row.category };
  },
  changes: "monthly-expenses@1",
};

const failures = async (ingest: Ingest<ExpenseRow>, validate = true) =>
  (await runConformance(expensesIngestConformance, probe(expensesIngest, ingest, validate)))
    .filter((r) => !r.ok)
    .map((r) => r.name);

describe("expenses.ingest@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("expenses.ingest@1")).toBe(expensesIngest);
    expect(await failures(handler(EXPENSES))).toEqual([]);
  });

  it.each([...FLAWS, ["splits names", /matches a category/] as const])(
    "fails a provider that %s",
    async (flaw, name) => {
      expect((await failures(handler(EXPENSES, flaw))).join("\n")).toMatch(name);
    },
  );

  it("fails a client that does not check the envelope", async () => {
    const names = await failures(() => ({ inserted: 0, updated: 0, unchanged: 0, deleted: 0, rejected: [] }), false);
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
