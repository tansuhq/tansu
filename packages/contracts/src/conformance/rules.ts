import type { SingleClient } from "../define.ts";
import {
  type CapitalGainsTax,
  GainCategorySchema,
  type IncomeTax,
  type PensionFundRules,
  type StatePensionEstimate,
  TaxedIncomeKindSchema,
} from "../rules.ts";
import { repeatCase, same } from "./query.ts";
import { type ConformanceCase, type ConformanceSuite, expectRejection, expectThat } from "./suite.ts";

// The suites of the rule contracts. The schemas already hold what one answer
// must be (bands that ascend, rates within 0 and 1); these hold what answers
// must be to each other. Amounts are synthetic and in minor units.

/** `complete`: the provider fills its own settings, about an invented person. `none`: nobody filled them. */
export type RulesFixture = { settings: "complete" | "none" };

const COMPLETE: RulesFixture = { settings: "complete" };
const YEAR = 2030;
const GROSS = [1, 500_000, 1_000_000, 1_500_000, 2_500_000, 4_000_000, 6_000_000, 25_000_000];

const testCase = <Client>(
  name: string,
  run: (client: Client) => Promise<void>,
  fixture: RulesFixture = COMPLETE,
): ConformanceCase<RulesFixture, Client> => ({ name, fixture, run });

type Tax = SingleClient<IncomeTax>;

export const incomeTaxConformance: ConformanceSuite<RulesFixture, Tax> = {
  contractId: "income-tax@1",
  cases: [
    testCase("rejects a negative gross", (tax: Tax) =>
      expectRejection(
        () => tax.annual({ year: YEAR, kind: "pension", gross: -1 }),
        "invalid_input",
        "a negative gross is invalid input",
      ),
    ),
    repeatCase<RulesFixture, Tax>(COMPLETE, (tax) => tax.annual({ year: YEAR, kind: "pension", gross: 2_000_000 })),
    testCase("answers bands for every kind of income", async (tax: Tax) => {
      for (const kind of TaxedIncomeKindSchema.options)
        expectThat((await tax.bands({ year: YEAR, kind })).at(-1)?.upTo === null, `${kind}: the top band is open`);
    }),
    testCase("takes nothing from nothing", async (tax: Tax) => {
      for (const kind of TaxedIncomeKindSchema.options) {
        const { tax: due, net } = await tax.annual({ year: YEAR, kind, gross: 0 });
        expectThat(due === 0 && net === 0, `${kind}: zero in, zero out`);
      }
    }),
    testCase("leaves gross minus tax, and accounts for the tax", async (tax: Tax) => {
      for (const kind of TaxedIncomeKindSchema.options)
        for (const gross of GROSS) {
          const { tax: due, net, breakdown } = await tax.annual({ year: YEAR, kind, gross });
          expectThat(net === gross - due, `${kind}: net is gross minus tax`);
          expectThat(breakdown.reduce((sum, { amount }) => sum + amount, 0) === due, `${kind}: the breakdown adds up`);
        }
    }),
    testCase("never takes less from twice the income", async (tax: Tax) => {
      for (const kind of TaxedIncomeKindSchema.options)
        for (const gross of GROSS) {
          const [one, two] = await Promise.all(
            [gross, 2 * gross].map((amount) => tax.annual({ year: YEAR, kind, gross: amount })),
          );
          expectThat((two?.tax ?? 0) >= (one?.tax ?? 0), `${kind}: tax does not fall`);
        }
    }),
    testCase("answers for a year nobody has legislated yet", async (tax: Tax) => {
      const far = await tax.annual({ year: 2100, kind: "pension", gross: 3_000_000 });
      expectThat(far.tax > 0 && far.net > 0, "the latest known rules apply");
    }),
  ],
};

type Gains = SingleClient<CapitalGainsTax>;

export const capitalGainsTaxConformance: ConformanceSuite<RulesFixture, Gains> = {
  contractId: "capital-gains-tax@1",
  cases: [
    testCase("rejects a category it does not know", (gains: Gains) =>
      expectRejection(
        () => gains.tax({ year: YEAR, gain: 1, category: "stamps" as "other" }),
        "invalid_input",
        "an unknown category is invalid input",
      ),
    ),
    repeatCase<RulesFixture, Gains>(COMPLETE, (gains) => gains.tax({ year: YEAR, gain: 12_345, category: "fund" })),
    testCase("does not tax a loss, nor nothing", async (gains: Gains) => {
      for (const category of GainCategorySchema.options)
        for (const gain of [0, -1, -5_000_000])
          expectThat((await gains.tax({ year: YEAR, gain, category })) === 0, `${category}: no gain, no tax`);
    }),
    testCase("never takes less from a larger gain, nor more than the gain", async (gains: Gains) => {
      for (const category of GainCategorySchema.options) {
        let before = 0;
        for (const gain of GROSS) {
          const due = await gains.tax({ year: YEAR, gain, category });
          expectThat(due >= before && due <= gain, `${category}: tax grows with the gain, within it`);
          before = due;
        }
      }
    }),
  ],
};

type Pension = SingleClient<StatePensionEstimate>;
const ASK = { workEnds: "2040-12", salaryGrowth: 0, asOf: "2030-01" } as const;

export const statePensionEstimateConformance: ConformanceSuite<RulesFixture, Pension> = {
  contractId: "state-pension-estimate@1",
  cases: [
    testCase("rejects a month that does not exist", (pension: Pension) =>
      expectRejection(
        () => pension.estimate({ ...ASK, workEnds: "2040-13" }),
        "invalid_input",
        "a malformed month is invalid input",
      ),
    ),
    repeatCase<RulesFixture, Pension>(COMPLETE, (pension) => pension.estimate(ASK)),
    testCase(
      "answers null when its settings are incomplete",
      async (pension: Pension) => {
        expectThat((await pension.estimate(ASK)) === null, "no estimate, rather than a pension of zero");
      },
      { settings: "none" },
    ),
    testCase("pays only after the month it is asked in", async (pension: Pension) => {
      for (const claim of ["standard", "earliest"] as const)
        for (const asOf of ["2030-01", "2095-01"]) {
          const all = (await pension.estimate({ ...ASK, asOf, claim }))?.payments ?? [];
          expectThat(all.length > 0 && all.every(({ from }) => from > asOf), `${claim}: every payment is ahead`);
        }
    }),
    testCase("does not pay less for working longer", async (pension: Pension) => {
      let before = 0;
      for (const workEnds of ["2030-06", "2035-12", "2040-12", "2050-12"]) {
        const first = (await pension.estimate({ ...ASK, workEnds }))?.payments[0]?.annualGross ?? -1;
        expectThat(first >= before, "the first payment does not fall");
        before = first;
      }
    }),
    testCase("starts no later on the earliest claim than on the standard one", async (pension: Pension) => {
      const from = async (claim: "earliest" | "standard") =>
        (await pension.estimate({ ...ASK, workEnds: "2050-12", claim }))?.payments[0]?.from ?? "";
      const [earliest, standard] = [await from("earliest"), await from("standard")];
      expectThat(earliest !== "" && earliest <= standard, "the earliest claim is not after the standard one");
    }),
  ],
};

type Fund = SingleClient<PensionFundRules>;
const WINDOWS = [
  { workEnds: "2031-06", statePensionFrom: "2060-04" },
  { workEnds: "2052-06", statePensionFrom: "2060-04" },
  { workEnds: "2058-06", statePensionFrom: "2060-04" },
  { workEnds: "2063-06", statePensionFrom: "2060-04" },
] as const;

export const pensionFundRulesConformance: ConformanceSuite<RulesFixture, Fund> = {
  contractId: "pension-fund-rules@1",
  cases: [
    testCase("rejects a negative membership", (fund: Fund) =>
      expectRejection(
        () => fund.payoutTax({ yearsOfMembership: -1 }),
        "invalid_input",
        "a negative membership is invalid input",
      ),
    ),
    testCase("answers the same input with the same output", async (fund: Fund) => {
      const all = async () => [
        await fund.returnsTax(),
        await fund.employerContribution({ annualGrossSalary: 3_000_000 }),
        await fund.payoutTax({ yearsOfMembership: 20 }),
        await fund.payoutWindows({ ...WINDOWS[0], mode: "unemployed" }),
      ];
      expectThat(same(await all(), await all()), "two calls with one input give one answer");
    }),
    testCase("takes no contribution from no salary", async (fund: Fund) => {
      expectThat((await fund.employerContribution({ annualGrossSalary: 0 })) === 0, "zero in, zero out");
    }),
    testCase("does not tax a longer membership more", async (fund: Fund) => {
      let before = 1;
      for (const yearsOfMembership of [0, 5, 15, 15.5, 25, 35, 60]) {
        const rate = await fund.payoutTax({ yearsOfMembership });
        expectThat(rate <= before, "the rate does not rise");
        before = rate;
      }
    }),
    testCase("answers windows in order, none for the unemployed before work ends", async (fund: Fund) => {
      for (const mode of ["standard", "unemployed"] as const)
        for (const query of WINDOWS) {
          const windows = await fund.payoutWindows({ ...query, mode });
          expectThat(
            windows.every(({ from }, i) => i === 0 || from >= (windows[i - 1]?.from ?? "")),
            `${mode}: windows ascend`,
          );
          if (mode === "unemployed")
            expectThat(
              windows.every(({ from }) => from >= query.workEnds),
              "nobody is unemployed while working",
            );
          expectThat(
            windows.some(({ kind }) => kind === "at-retirement"),
            `${mode}: the fund pays at retirement`,
          );
        }
    }),
  ],
};
