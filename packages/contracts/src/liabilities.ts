import { z } from "zod";
import { defineContract } from "./define.ts";
import { defineIngestion } from "./ingestion.ts";
import { NonNegativeMoneySchema } from "./money.ts";
import { MonthRangeSchema, MonthSchema } from "./time.ts";

// The liability contracts (docs/contracts/v1.md). Their conformance suites
// are in conformance/liabilities.ts and conformance/debts-ingest.ts.

export const LiabilityKindSchema = z.enum(["mortgage", "loan", "credit", "other"]);
export type LiabilityKind = z.infer<typeof LiabilityKindSchema>;

export const LiabilityMonthSchema = z.object({
  month: MonthSchema,
  /** Outstanding at month end. */
  balance: NonNegativeMoneySchema,
  /** Paid during the month, interest included. */
  payment: NonNegativeMoneySchema,
  /** The interest part of the payment. */
  interest: NonNegativeMoneySchema,
  /** True after the current month. */
  projected: z.boolean(),
});
export type LiabilityMonth = z.infer<typeof LiabilityMonthSchema>;

export const LiabilitySchema = z.object({
  id: z.string().min(1),
  /** User data, shown as is. */
  name: z.string().min(1),
  kind: LiabilityKindSchema,
  /** The months of the range in which the liability exists, ascending, without gaps. */
  schedule: z.array(LiabilityMonthSchema).min(1),
});
export type Liability = z.infer<typeof LiabilitySchema>;

export const liabilities = defineContract({
  id: "liabilities@1",
  kind: "query",
  cardinality: "multi",
  methods: { list: { input: MonthRangeSchema, output: z.array(LiabilitySchema) } },
});
export type Liabilities = typeof liabilities;

/** One row of `debts.ingest@1`, without its `externalId`. */
export const DebtScheduleRowSchema = z.object({
  /** Matched by name, ignoring case and outer spaces; created if missing. */
  liability: z.string().trim().min(1).max(100),
  /** For a liability the row creates; one that exists keeps its own. */
  kind: LiabilityKindSchema,
  month: MonthSchema,
  balance: NonNegativeMoneySchema,
  payment: NonNegativeMoneySchema.optional(),
  interest: NonNegativeMoneySchema.optional(),
});
export type DebtScheduleRow = z.infer<typeof DebtScheduleRowSchema>;

export const debtsIngest = defineIngestion("debts.ingest@1");
export type DebtsIngest = typeof debtsIngest;
