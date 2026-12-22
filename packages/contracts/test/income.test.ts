import { describe, expect, it } from "vitest";
import {
  type IncomeFixture,
  incomeIngestConformance,
  monthlyIncomeConformance,
  runConformance,
} from "../src/conformance/index.ts";
import {
  CONTRACTS,
  type ContractImplementation,
  type IncomeRow,
  IncomeRowSchema,
  incomeIngest,
  type MonthlyIncome,
  type MonthlyIncomeRow,
  monthlyIncome,
  monthsInRange,
  type SingleClient,
  validatingClient,
} from "../src/index.ts";
import { FLAWS, handler, type Ingest, probe, type RowType } from "./ingest-reference.ts";

type Provider = ContractImplementation<MonthlyIncome>;

/** The simplest provider of `monthly-income@1`: arrays in memory. */
function reference({ today, sources, entries }: IncomeFixture): Provider {
  const listed = sources.map((source, i) => ({ id: `s${i + 1}`, ...source }));
  const sum = (list: IncomeFixture["entries"]) => list.reduce((total, { amount }) => total + amount, 0);
  const current = today.slice(0, 7);
  return {
    sources: () => listed,
    series: (range) =>
      [...monthsInRange(range)].map((month) => {
        const own = entries.filter((entry) => entry.month === month);
        const past = own.length === 0 ? "none" : month > current ? "partial" : "complete";
        return {
          month,
          status: month === current ? "partial" : past,
          total: sum(own),
          bySource: listed
            .map(({ id, name }) => ({ sourceId: id, own: own.filter(({ source }) => source === name) }))
            .filter((split) => split.own.length > 0)
            .map((split) => ({ sourceId: split.sourceId, amount: sum(split.own) })),
        };
      }),
  };
}

const failed = (results: { name: string; ok: boolean }[]) =>
  results
    .filter(({ ok }) => !ok)
    .map(({ name }) => name)
    .join("\n");

const monthly = async (alter: (good: Provider) => Provider = (good) => good) =>
  failed(
    await runConformance(
      monthlyIncomeConformance,
      (fixture) =>
        validatingClient(
          monthlyIncome,
          alter(reference(fixture)),
          "reference",
        ) as unknown as SingleClient<MonthlyIncome>,
    ),
  );

describe("monthly-income@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("monthly-income@1")).toBe(monthlyIncome);
    expect(await monthly()).toBe("");
  });

  const months =
    (change: (answer: MonthlyIncomeRow[]) => MonthlyIncomeRow[]) =>
    (good: Provider): Provider => ({ ...good, series: async (range) => change(await good.series(range)) });
  const each = (change: (month: MonthlyIncomeRow) => MonthlyIncomeRow) => months((answer) => answer.map(change));

  it.each<[string, (good: Provider) => Provider, RegExp]>([
    ["leaves gaps out", months((a) => a.filter((m) => m.status !== "none")), /one entry per month/],
    ["calls the current month complete", each((m) => ({ ...m, status: m.total ? "complete" : "none" })), /apart/],
    [
      "drops corrections",
      each((m) => ({ ...m, total: Math.max(0, ...m.bySource.map((s) => s.amount)) })),
      /corrections/,
    ],
    ["puts everything in one source", each((m) => ({ ...m, bySource: m.bySource.slice(0, 1) })), /by source/],
    [
      "lists a source twice",
      each((m) => ({ ...m, bySource: m.bySource.flatMap((s) => [s, { ...s, amount: 0 }]) })),
      /by source/,
    ],
    [
      "forgets the kinds",
      (g) => ({ ...g, sources: async () => (await g.sources()).map((s) => ({ ...s, kind: "other" })) }),
      /their kind/,
    ],
    ["leaves a source out", (g) => ({ ...g, sources: async () => (await g.sources()).slice(1) }), /by source/],
    ["makes up a total for an empty store", each((m) => ({ ...m, total: m.total || 1 })), /empty store/],
    ["is not deterministic", each((m) => ({ ...m, total: Math.floor(Math.random() * 1e6) })), /same input/],
  ])("fails a provider that %s", async (_, alter, name) => {
    expect(await monthly(alter)).toMatch(name);
  });

  it("fails a client that does not validate its input", async () => {
    const lenient = { sources: async () => [], series: async () => [] } as unknown as SingleClient<MonthlyIncome>;
    const names = failed(await runConformance(monthlyIncomeConformance, () => lenient)).split("\n");
    expect(names.filter((name) => name.startsWith("rejects"))).toHaveLength(4);
  });
});

const named = (row: IncomeRow, rows: readonly IncomeRow[]) =>
  rows.find(({ source }) => source.toLowerCase() === row.source.toLowerCase());
const INCOME: RowType<IncomeRow> = {
  schema: IncomeRowSchema,
  month: (row) => row.month,
  settle: (row, rows) => {
    const { source, kind = "other" } = named(row, rows) ?? row;
    return { ...row, source, kind };
  },
  changes: "monthly-income@1",
};

const ingesting = async (ingest: Ingest<IncomeRow>) =>
  failed(await runConformance(incomeIngestConformance, probe(incomeIngest, ingest)));

describe("income.ingest@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("income.ingest@1")).toBe(incomeIngest);
    expect(await ingesting(handler(INCOME))).toBe("");
  });

  it.each([...FLAWS, ["splits names", /matches a source/] as const])("fails a provider that %s", async (flaw, name) => {
    expect(await ingesting(handler(INCOME, flaw))).toMatch(name);
  });

  it("fails a provider that lets a row change its source's kind", async () => {
    const settle: typeof INCOME.settle = (row, rows) => ({ ...INCOME.settle(row, rows), kind: row.kind ?? "other" });
    expect(await ingesting(handler({ ...INCOME, settle }))).toMatch(/leaves an existing one's alone/);
  });
});
