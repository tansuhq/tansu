import { z } from "zod";
import { defineContract } from "./define.ts";
import { MoneySchema, NonNegativeMoneySchema } from "./money.ts";
import { MonthSchema, RateSchema } from "./time.ts";

// The rule contracts of the country packs (docs/contracts/v1.md, Rule
// contracts): pure functions of what the consumer simulates and of the
// pack's own settings. Their conformance suites are in conformance/rules.ts.

const YearSchema = z.int().min(1900).max(9999);
/** A rate that is a share or a tax: from nothing to all of it. */
const ShareSchema = RateSchema.min(0).max(1);
const I18nKeySchema = z.string().regex(/^[a-z][a-z0-9-]*:[A-Za-z0-9_.-]+$/);

export const TaxedIncomeKindSchema = z.enum(["employment", "pension", "self-employment"]);
export type TaxedIncomeKind = z.infer<typeof TaxedIncomeKindSchema>;

/** `upTo: null` is the open top band, never `Infinity`, which JSON turns into null anyway (rule 27). */
export const TaxBandSchema = z.object({ upTo: NonNegativeMoneySchema.nullable(), rate: ShareSchema });
export type TaxBand = z.infer<typeof TaxBandSchema>;

const TaxBandsSchema = z
  .array(TaxBandSchema)
  .min(1)
  .refine(
    (bands) =>
      bands.every(({ upTo }, i) =>
        i === bands.length - 1 ? upTo === null : upTo !== null && upTo > (bands[i - 1]?.upTo ?? 0),
      ),
    { message: "bands ascend, and the last one alone is open" },
  );

export const incomeTax = defineContract({
  id: "income-tax@1",
  kind: "rule",
  cardinality: "single",
  methods: {
    bands: { input: z.object({ year: YearSchema, kind: TaxedIncomeKindSchema }), output: TaxBandsSchema },
    annual: {
      /** `gross` is the year's taxable income: social contributions are already out of it. */
      input: z.object({ year: YearSchema, kind: TaxedIncomeKindSchema, gross: NonNegativeMoneySchema }),
      output: z.object({
        tax: NonNegativeMoneySchema,
        net: MoneySchema,
        breakdown: z.array(z.object({ label: I18nKeySchema, amount: MoneySchema })),
      }),
    },
  },
});
export type IncomeTax = typeof incomeTax;

export const GainCategorySchema = z.enum(["equity", "fund", "government-bond", "other"]);
export type GainCategory = z.infer<typeof GainCategorySchema>;

export const capitalGainsTax = defineContract({
  id: "capital-gains-tax@1",
  kind: "rule",
  cardinality: "single",
  methods: {
    tax: {
      input: z.object({ year: YearSchema, gain: MoneySchema, category: GainCategorySchema }),
      output: NonNegativeMoneySchema,
    },
  },
});
export type CapitalGainsTax = typeof capitalGainsTax;

/** `earliest`: the first route the rules open; `standard`: the ordinary pension age. */
export const PensionClaimSchema = z.enum(["earliest", "standard"]);
export type PensionClaim = z.infer<typeof PensionClaimSchema>;

export const StatePensionSchema = z.object({
  /** Each one replaces the one before; ascending by `from`; in the prices of `asOf`. */
  payments: z
    .array(z.object({ from: MonthSchema, annualGross: NonNegativeMoneySchema, label: I18nKeySchema }))
    .min(1)
    .refine((all) => all.every(({ from }, i) => i === 0 || from > (all[i - 1]?.from ?? "")), {
      message: "payments ascend by month",
    }),
  assumptions: z.array(z.object({ label: I18nKeySchema, value: z.string() })),
});
export type StatePension = z.infer<typeof StatePensionSchema>;

export const statePensionEstimate = defineContract({
  id: "state-pension-estimate@1",
  kind: "rule",
  cardinality: "single",
  methods: {
    estimate: {
      input: z.object({
        workEnds: MonthSchema,
        /** A year, above inflation. */
        salaryGrowth: RateSchema.min(-1).max(1),
        asOf: MonthSchema,
        claim: PensionClaimSchema.default("standard"),
      }),
      // Null: the pack's settings are incomplete.
      output: StatePensionSchema.nullable(),
    },
  },
});
export type StatePensionEstimate = typeof statePensionEstimate;

export const PayoutWindowSchema = z.object({
  kind: z.enum(["early-income", "redemption", "at-retirement"]),
  /** The earliest month the rules allow. */
  from: MonthSchema,
  /** The length of a staged payout; null when the rules set none. */
  months: z.int().min(1).nullable(),
  /** The part of what the fund then holds that it can pay out. */
  share: ShareSchema,
});
export type PayoutWindow = z.infer<typeof PayoutWindowSchema>;

export const pensionFundRules = defineContract({
  id: "pension-fund-rules@1",
  kind: "rule",
  cardinality: "single",
  methods: {
    returnsTax: { input: z.void(), output: ShareSchema },
    employerContribution: {
      input: z.object({ annualGrossSalary: NonNegativeMoneySchema }),
      output: NonNegativeMoneySchema,
    },
    payoutWindows: {
      input: z.object({
        workEnds: MonthSchema,
        statePensionFrom: MonthSchema,
        mode: z.enum(["standard", "unemployed"]),
      }),
      output: z.array(PayoutWindowSchema),
    },
    /** On the part of a payout that was paid in; returns were taxed as they came. */
    payoutTax: { input: z.object({ yearsOfMembership: z.number().min(0).max(120) }), output: ShareSchema },
  },
});
export type PensionFundRules = typeof pensionFundRules;
