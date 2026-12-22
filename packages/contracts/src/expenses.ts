import { z } from "zod";
import { defineContract } from "./define.ts";
import { defineIngestion } from "./ingestion.ts";
import { MoneySchema } from "./money.ts";
import { IsoDateSchema, MonthRangeSchema, MonthSchema, PrecisionSchema } from "./time.ts";

// The expense contracts (docs/contracts/v1.md). Their conformance suites are
// in conformance/expenses.ts and conformance/expenses-ingest.ts.

const IdSchema = z.string().min(1);

type Dated = { date: string; precision: "day" | "month" };
const firstOfMonth = (row: Dated) => row.precision === "day" || row.date.endsWith("-01");
const FIRST_OF_MONTH = { message: "a month-precision date is the first of the month", path: ["date"] };

export const ExpenseTransactionSchema = z
  .object({
    id: IdSchema,
    date: IsoDateSchema,
    precision: PrecisionSchema,
    /** Positive is spending; negative is a refund. */
    amount: MoneySchema,
    categoryId: IdSchema,
    merchant: z.string().min(1).nullable(),
    description: z.string().min(1).nullable(),
    /** Set on rows a connector wrote. */
    source: z.string().min(1).nullable(),
    externalId: z.string().min(1).nullable(),
    version: z.int().min(1),
  })
  .refine(firstOfMonth, FIRST_OF_MONTH);
export type ExpenseTransaction = z.infer<typeof ExpenseTransactionSchema>;

export const ExpenseCategorySchema = z.object({
  id: IdSchema,
  /** User data, shown as is. */
  name: z.string().min(1),
  /** A fixed cost (rent) rather than a flexible one. */
  fixed: z.boolean(),
  /** Creation order, from 1: colours are appended, never reordered. */
  order: z.int().min(1),
});
export type ExpenseCategory = z.infer<typeof ExpenseCategorySchema>;

export const expenseTransactions = defineContract({
  id: "expense-transactions@1",
  kind: "query",
  cardinality: "single",
  methods: {
    list: {
      input: MonthRangeSchema.safeExtend({
        categoryId: IdSchema.optional(),
        merchant: z.string().min(1).optional(),
        limit: z.int().min(1).max(1000).default(500),
        cursor: z.string().min(1).nullish(),
      }),
      output: z.object({ rows: z.array(ExpenseTransactionSchema), nextCursor: z.string().min(1).nullable() }),
    },
    categories: { input: z.void(), output: z.array(ExpenseCategorySchema) },
  },
});
export type ExpenseTransactions = typeof expenseTransactions;

/** `none`: no data; `partial`: the current month, or a later one with rows; `complete`: the rest. */
export const MonthStatusSchema = z.enum(["complete", "partial", "none"]);
export type MonthStatus = z.infer<typeof MonthStatusSchema>;

export const MonthlyExpensesSchema = z.object({
  month: MonthSchema,
  status: MonthStatusSchema,
  /** Net of refunds. */
  total: MoneySchema,
  /** The part in fixed categories. */
  fixed: MoneySchema,
  byCategory: z.array(z.object({ categoryId: IdSchema, amount: MoneySchema })),
});
export type MonthlyExpensesRow = z.infer<typeof MonthlyExpensesSchema>;

export const monthlyExpenses = defineContract({
  id: "monthly-expenses@1",
  kind: "query",
  cardinality: "single",
  methods: { series: { input: MonthRangeSchema, output: z.array(MonthlyExpensesSchema) } },
});
export type MonthlyExpenses = typeof monthlyExpenses;

/** One row of `expenses.ingest@1`, without its `externalId`. */
export const ExpenseRowSchema = z
  .object({
    date: IsoDateSchema,
    precision: PrecisionSchema,
    /** Positive is spending; negative is a refund. */
    amount: MoneySchema,
    /** Matched by name, ignoring case and outer spaces; created if missing. */
    category: z.string().trim().min(1).max(100),
    merchant: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().min(1).max(1000).optional(),
  })
  .refine(firstOfMonth, FIRST_OF_MONTH);
export type ExpenseRow = z.infer<typeof ExpenseRowSchema>;

export const expensesIngest = defineIngestion("expenses.ingest@1");
export type ExpensesIngest = typeof expensesIngest;
