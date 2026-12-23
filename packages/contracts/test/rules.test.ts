import { describe, expect, it } from "vitest";
import {
  type ConformanceSuite,
  conformanceSuite,
  type RulesFixture,
  runConformance,
} from "../src/conformance/index.ts";
import {
  addMonths,
  CONTRACTS,
  type ContractDefinition,
  type IncomeTax,
  type PensionFundRules,
  roundMinor,
  type StatePensionEstimate,
  type TaxBand,
  validatingClient,
} from "../src/index.ts";

/** The names of the cases `provider` fails, through the client a consumer gets. */
async function failed(id: string, provider: (fixture: RulesFixture) => object): Promise<string[]> {
  const suite = conformanceSuite(id) as ConformanceSuite<RulesFixture, never>;
  const contract = CONTRACTS.get(id) as ContractDefinition;
  const results = await runConformance(
    suite,
    (fixture) => validatingClient(contract, provider(fixture) as never, "reference") as never,
  );
  return results.filter(({ ok }) => !ok).map(({ name }) => name);
}

// An invented country: a tenth up to 10,000.00, then a quarter.
const bands: TaxBand[] = [
  { upTo: 1_000_000, rate: 0.1 },
  { upTo: null, rate: 0.25 },
];
const taxOn = (gross: number) => roundMinor(Math.min(gross, 1_000_000) * 0.1 + Math.max(0, gross - 1_000_000) * 0.25);
type Annual = Parameters<ReturnType<typeof incomeTaxOf>["annual"]>[0];
const incomeTaxOf = (due: (gross: number) => number = taxOn) => ({
  bands: () => bands,
  annual: ({ gross }: { gross: number; year: number; kind: string }) => ({
    tax: due(gross),
    net: gross - due(gross),
    breakdown: [{ label: "nowhere:tax.income", amount: due(gross) }],
  }),
});

describe("income-tax@1", () => {
  it("passes a correct provider", async () => {
    expect(await failed("income-tax@1", () => incomeTaxOf())).toEqual([]);
  });

  it.each<[string, object, string]>([
    ["taxes nothing", incomeTaxOf((gross) => taxOn(gross) + (gross === 0 ? 1 : 0)), "takes nothing from nothing"],
    ["falls", incomeTaxOf((gross) => (gross > 9_000_000 ? 0 : taxOn(gross))), "never takes less from twice the income"],
    [
      "has a net that is not the rest",
      { ...incomeTaxOf(), annual: (q: Annual) => ({ ...incomeTaxOf().annual(q), net: q.gross }) },
      "leaves gross minus tax, and accounts for the tax",
    ],
    [
      "has a breakdown that does not add up",
      { ...incomeTaxOf(), annual: (q: Annual) => ({ ...incomeTaxOf().annual(q), breakdown: [] }) },
      "leaves gross minus tax, and accounts for the tax",
    ],
    [
      "knows no future",
      { ...incomeTaxOf(), annual: (q: Annual) => incomeTaxOf((gross) => (q.year > 2050 ? 0 : taxOn(gross))).annual(q) },
      "answers for a year nobody has legislated yet",
    ],
  ])("fails a provider that %s", async (_name, provider, expected) => {
    expect(await failed("income-tax@1", () => provider)).toContain(expected);
  });

  it("refuses bands that are not a scale (rule 27)", () => {
    const { output } = (CONTRACTS.get("income-tax@1") as IncomeTax).methods.bands;
    const open = { upTo: null, rate: 0.4 };
    for (const bad of [
      [],
      [{ upTo: 100, rate: 0.1 }],
      [{ upTo: Number.POSITIVE_INFINITY, rate: 0.1 }],
      [open, open],
      [{ upTo: 200, rate: 0.1 }, { upTo: 100, rate: 0.2 }, open],
      [{ upTo: null, rate: 1.4 }],
    ])
      expect(output.safeParse(bad).success).toBe(false);
    expect(output.safeParse([{ upTo: 100, rate: 0.1 }, open]).success).toBe(true);
  });
});

describe("capital-gains-tax@1", () => {
  const flat = ({ gain }: { gain: number }) => roundMinor(Math.max(0, gain) * 0.2);

  it("passes a correct provider", async () => {
    expect(await failed("capital-gains-tax@1", () => ({ tax: flat }))).toEqual([]);
  });

  it("fails one that taxes losses, one whose tax falls and one that takes more than the gain", async () => {
    const loss = ({ gain }: { gain: number }) => Math.abs(gain);
    expect(await failed("capital-gains-tax@1", () => ({ tax: loss }))).toEqual(["does not tax a loss, nor nothing"]);
    const larger = "never takes less from a larger gain, nor more than the gain";
    const falls = (q: { gain: number }) => (q.gain > 5_000_000 ? 0 : flat(q));
    expect(await failed("capital-gains-tax@1", () => ({ tax: falls }))).toEqual([larger]);
    expect(await failed("capital-gains-tax@1", () => ({ tax: (q: { gain: number }) => 6 * flat(q) }))).toEqual([
      larger,
    ]);
  });
});

type Ask = { workEnds: string; asOf: string; claim: string };

describe("state-pension-estimate@1", () => {
  const pension =
    (change: (payment: { from: string; annualGross: number }, q: Ask) => object = (payment) => payment) =>
    ({ settings }: RulesFixture) => ({
      estimate: (q: Ask) => {
        if (settings === "none") return null;
        const due = q.claim === "earliest" ? "2057-03" : "2060-04";
        const from = due > q.asOf ? due : addMonths(q.asOf, 1);
        const annualGross = Number(q.workEnds.slice(0, 4)) * 1_000;
        return { payments: [{ label: "nowhere:pension", ...change({ from, annualGross }, q) }], assumptions: [] };
      },
    });

  it("passes a correct provider", async () => {
    expect(await failed("state-pension-estimate@1", pension())).toEqual([]);
  });

  it("claims the standard pension when nobody says", () => {
    const { input } = (CONTRACTS.get("state-pension-estimate@1") as StatePensionEstimate).methods.estimate;
    expect(input.parse({ workEnds: "2040-12", salaryGrowth: 0, asOf: "2030-01" }).claim).toBe("standard");
  });

  it("fails one that pays in the past, less for more work, too late, or without settings", async () => {
    expect(
      await failed(
        "state-pension-estimate@1",
        pension((p) => ({ ...p, from: "2060-04" })),
      ),
    ).toEqual(["pays only after the month it is asked in"]);
    expect(
      await failed(
        "state-pension-estimate@1",
        pension((p) => ({ ...p, annualGross: 9_999_999 - p.annualGross })),
      ),
    ).toEqual(["does not pay less for working longer"]);
    expect(
      await failed(
        "state-pension-estimate@1",
        pension((p, { claim, asOf }) => (claim === "earliest" && asOf < "2060" ? { ...p, from: "2070-01" } : p)),
      ),
    ).toEqual(["starts no later on the earliest claim than on the standard one"]);
    expect(await failed("state-pension-estimate@1", () => pension()({ settings: "complete" }))).toEqual([
      "answers null when its settings are incomplete",
    ]);
  });

  it("refuses payments out of order", () => {
    const { output } = (CONTRACTS.get("state-pension-estimate@1") as StatePensionEstimate).methods.estimate;
    const payment = (from: string) => ({ from, annualGross: 1, label: "nowhere:pension" });
    const answer = (...months: string[]) => ({ payments: months.map(payment), assumptions: [] });
    expect(output.safeParse(answer("2057-03", "2060-04")).success).toBe(true);
    for (const bad of [answer(), answer("2060-04", "2057-03"), answer("2060-04", "2060-04")])
      expect(output.safeParse(bad).success).toBe(false);
  });
});

describe("pension-fund-rules@1", () => {
  type Windows = { workEnds: string; statePensionFrom: string };
  const later = (a: string, b: string) => (a > b ? a : b);
  const fund = {
    returnsTax: () => 0.1,
    employerContribution: ({ annualGrossSalary }: { annualGrossSalary: number }) =>
      roundMinor(annualGrossSalary * 0.05),
    payoutTax: ({ yearsOfMembership }: { yearsOfMembership: number }) => Math.max(0.1, 0.2 - yearsOfMembership / 100),
    payoutWindows: ({ workEnds, statePensionFrom }: Windows) => [
      { kind: "at-retirement", from: later(workEnds, statePensionFrom), months: null, share: 1 },
    ],
  };
  const failing = (change: object) => failed("pension-fund-rules@1", () => ({ ...fund, ...change }));

  it("passes a correct provider", async () => {
    expect(await failing({})).toEqual([]);
  });

  it("fails one that breaks each rule", async () => {
    const order = ["answers windows in order, none for the unemployed before work ends"];
    expect(await failing({ employerContribution: () => 1 })).toEqual(["takes no contribution from no salary"]);
    expect(
      await failing({ payoutTax: (q: { yearsOfMembership: number }) => Math.min(1, q.yearsOfMembership / 100) }),
    ).toEqual(["does not tax a longer membership more"]);
    expect(await failing({ payoutWindows: () => [] })).toEqual(order);
    expect(
      await failing({
        payoutWindows: (q: Windows) => [
          ...fund.payoutWindows(q),
          { kind: "redemption", from: "2064-01", months: null, share: 1 },
          { kind: "redemption", from: "2063-12", months: null, share: 1 },
        ],
      }),
    ).toEqual(order);
    expect(
      await failing({
        payoutWindows: (q: Windows) => [
          { kind: "early-income", from: "2031-01", months: 12, share: 1 },
          ...fund.payoutWindows(q),
        ],
      }),
    ).toEqual(order);
  });

  it("refuses a share over the whole and a payout of no months", () => {
    const { output } = (CONTRACTS.get("pension-fund-rules@1") as PensionFundRules).methods.payoutWindows;
    const good = { kind: "early-income", from: "2031-01", months: 12, share: 1 };
    expect(output.safeParse([good]).success).toBe(true);
    for (const bad of [
      { ...good, share: 1.1 },
      { ...good, months: 0 },
      { ...good, from: "2031" },
    ])
      expect(output.safeParse([bad]).success).toBe(false);
  });
});
