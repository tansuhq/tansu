import { z } from "zod";
import { defineContract } from "./define.ts";
import { defineIngestion } from "./ingestion.ts";
import { MoneySchema } from "./money.ts";
import { MonthStatusSchema } from "./monthly.ts";
import { MonthRangeSchema, MonthSchema } from "./time.ts";

// The income contracts (docs/contracts/v1.md). Their conformance suites are
// in conformance/income.ts and conformance/income-ingest.ts.

const IdSchema = z.string().min(1);

/** `work` stops at the simulated end of work; the others go on. */
export const IncomeKindSchema = z.enum(["work", "pension", "property", "investment", "other"]);
export type IncomeKind = z.infer<typeof IncomeKindSchema>;

export const IncomeSourceSchema = z.object({
  id: IdSchema,
  /** User data, shown as is. */
  name: z.string().min(1),
  kind: IncomeKindSchema,
});
export type IncomeSource = z.infer<typeof IncomeSourceSchema>;

export const MonthlyIncomeSchema = z.object({
  month: MonthSchema,
  status: MonthStatusSchema,
  /** Net of tax, as received. */
  total: MoneySchema,
  bySource: z.array(z.object({ sourceId: IdSchema, amount: MoneySchema })),
});
export type MonthlyIncomeRow = z.infer<typeof MonthlyIncomeSchema>;

export const monthlyIncome = defineContract({
  id: "monthly-income@1",
  kind: "query",
  cardinality: "single",
  methods: {
    series: { input: MonthRangeSchema, output: z.array(MonthlyIncomeSchema) },
    sources: { input: z.void(), output: z.array(IncomeSourceSchema) },
  },
});
export type MonthlyIncome = typeof monthlyIncome;

/** One row of `income.ingest@1`, without its `externalId`. */
export const IncomeRowSchema = z.object({
  month: MonthSchema,
  /** Matched by name, ignoring case and outer spaces; created if missing. */
  source: z.string().trim().min(1).max(100),
  /** For a source the row creates, `other` without it; one that exists keeps its own. */
  kind: IncomeKindSchema.optional(),
  /** Net of tax, as received; negative is a correction. */
  amount: MoneySchema,
});
export type IncomeRow = z.infer<typeof IncomeRowSchema>;

export const incomeIngest = defineIngestion("income.ingest@1");
export type IncomeIngest = typeof incomeIngest;
