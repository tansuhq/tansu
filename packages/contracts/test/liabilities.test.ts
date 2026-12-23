import { describe, expect, it } from "vitest";
import {
  debtsIngestConformance,
  liabilitiesConformance,
  liabilitiesFixtureProvider,
  runConformance,
} from "../src/conformance/index.ts";
import {
  CONTRACTS,
  type ContractImplementation,
  type DebtScheduleRow,
  DebtScheduleRowSchema,
  debtsIngest,
  type Liabilities,
  type Liability,
  type LiabilityMonth,
  liabilities,
  type MultiClient,
  validatingClient,
} from "../src/index.ts";
import { FLAWS, handler, type Ingest, probe, RELEASE_FLAWS, type RowType, releaser } from "./ingest-reference.ts";

type Provider = ContractImplementation<Liabilities>;

const failed = (results: { name: string; ok: boolean }[]) =>
  results
    .filter(({ ok }) => !ok)
    .map(({ name }) => name)
    .join("\n");

const listing = async (alter: (good: Provider) => Provider = (good) => good) =>
  failed(
    await runConformance(
      liabilitiesConformance,
      (fixture) =>
        validatingClient(
          liabilities,
          alter(liabilitiesFixtureProvider(fixture)),
          "reference",
        ) as unknown as MultiClient<Liabilities>,
    ),
  );

describe("the fixture provider", () => {
  const month = (name: string, balance: number, payment: number, interest: number) => ({
    month: name,
    balance,
    payment,
    interest,
  });
  const provider = (today: string, schedule: ReturnType<typeof month>[]) =>
    liabilitiesFixtureProvider({ today, liabilities: [{ name: "Van", kind: "loan", schedule }] });
  const year = { from: "2030-01", to: "2030-12" };

  it("repeats a balance over a gap and up to the current month", async () => {
    const [van] = await provider("2030-05-02", [month("2030-01", 50, 0, 0), month("2030-03", 20, 31, 1)]).list(year);
    expect(van?.schedule).toEqual([
      { ...month("2030-01", 50, 0, 0), projected: false },
      { ...month("2030-02", 50, 0, 0), projected: false },
      { ...month("2030-03", 20, 31, 1), projected: false },
      { ...month("2030-04", 20, 0, 0), projected: false },
      { ...month("2030-05", 20, 0, 0), projected: false },
    ]);
  });

  it("goes on with a schedule after the current month and stops where it does", async () => {
    const [van] = await provider("2030-01-31", [month("2030-01", 50, 0, 0), month("2030-02", 0, 51, 1)]).list(year);
    expect(van?.schedule.map((m) => [m.month, m.projected])).toEqual([
      ["2030-01", false],
      ["2030-02", true],
    ]);
  });
});

describe("liabilities@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("liabilities@1")).toBe(liabilities);
    expect(await listing()).toBe("");
  });

  const each =
    (change: (liability: Liability) => Liability) =>
    (good: Provider): Provider => ({ list: async (range) => ((await good.list(range)) as Liability[]).map(change) });
  const months = (change: (month: LiabilityMonth, i: number) => LiabilityMonth) =>
    each((liability) => ({ ...liability, schedule: liability.schedule.map(change) }));

  it.each<[string, (good: Provider) => Provider, RegExp]>([
    ["forgets the kinds", each((l) => ({ ...l, kind: "other" })), /with its kind/],
    ["gives every liability one id", each((l) => ({ ...l, id: "x" })), /each liability once/],
    ["lists one twice", (g) => ({ list: async (r) => [...(await g.list(r)), ...(await g.list(r))] }), /each liability/],
    ["leaves a gap", each((l) => ({ ...l, schedule: l.schedule.filter((_, i) => i !== 1) })), /covers every month/],
    [
      "goes on after the last payment",
      each((l) => ({
        ...l,
        schedule: [
          ...l.schedule,
          { ...(l.schedule.at(-1) as LiabilityMonth), month: "2032-12", balance: 0, payment: 0, interest: 0 },
        ],
      })),
      /covers every month/,
    ],
    ["leaves the interest out of the payment", months((m) => ({ ...m, payment: m.payment - m.interest })), /splits/],
    ["projects nothing", months((m) => ({ ...m, projected: false })), /projected/],
    ["projects the current month", months((m) => ({ ...m, projected: m.month >= "2030-07" })), /projected/],
    ["ignores the range", (g) => ({ list: () => g.list({ from: "2020-01", to: "2040-12" }) }), /exactly its months/],
    ["starts each range afresh", months((m, i) => (i ? m : { ...m, payment: 0, interest: 0 })), /exactly its months/],
    [
      "invents a debt",
      (g) => ({
        list: async (r) => {
          const list = (await g.list(r)) as Liability[];
          return list.length
            ? list
            : [
                {
                  id: "x",
                  name: "x",
                  kind: "other",
                  schedule: [{ month: r.from, balance: 1, payment: 0, interest: 0, projected: false }],
                },
              ];
        },
      }),
      /empty store/,
    ],
    ["is not deterministic", months((m) => ({ ...m, balance: Math.floor(Math.random() * 1e6) })), /same input/],
  ])("fails a provider that %s", async (_, alter, name) => {
    expect(await listing(alter)).toMatch(name);
  });

  it("fails a client that does not validate its input", async () => {
    const lenient = { list: async () => [] } as unknown as MultiClient<Liabilities>;
    const names = failed(await runConformance(liabilitiesConformance, () => lenient)).split("\n");
    expect(names.filter((name) => name.startsWith("rejects"))).toHaveLength(4);
  });
});

const DEBTS: RowType<DebtScheduleRow> = {
  schema: DebtScheduleRowSchema,
  month: (row) => row.month,
  settle: (row, rows) => {
    const { liability, kind } = rows.find((r) => r.liability.toLowerCase() === row.liability.toLowerCase()) ?? row;
    return { ...row, liability, kind };
  },
  changes: "liabilities@1",
};

const ingesting = async (ingest: Ingest<DebtScheduleRow>) =>
  failed(await runConformance(debtsIngestConformance, probe(debtsIngest, ingest)));

describe("debts.ingest@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("debts.ingest@1")).toBe(debtsIngest);
    expect(await ingesting(handler(DEBTS))).toBe("");
  });

  it.each(RELEASE_FLAWS)("fails a provider whose release %s", async (flaw, name) => {
    const factory = probe(debtsIngest, handler(DEBTS), true, releaser(flaw));
    expect(failed(await runConformance(debtsIngestConformance, factory))).toMatch(name);
  });

  it.each([...FLAWS, ["splits names", /matches a liability/] as const])(
    "fails a provider that %s",
    async (flaw, name) => {
      expect(await ingesting(handler(DEBTS, flaw))).toMatch(name);
    },
  );

  it("fails a provider that lets a row change a liability's kind", async () => {
    const settle: typeof DEBTS.settle = (row, rows) => ({ ...DEBTS.settle(row, rows), kind: row.kind });
    expect(await ingesting(handler({ ...DEBTS, settle }))).toMatch(/leaves its kind alone/);
  });
});
