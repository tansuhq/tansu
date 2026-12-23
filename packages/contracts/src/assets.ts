import { z } from "zod";
import { defineContract } from "./define.ts";
import { defineIngestion } from "./ingestion.ts";
import { MoneySchema, NonNegativeMoneySchema } from "./money.ts";
import { MonthRangeSchema, MonthSchema } from "./time.ts";

// The asset and net-worth contracts (docs/contracts/v1.md). Their
// conformance suites are in conformance/assets.ts, conformance/net-worth.ts
// and conformance/asset-balances-ingest.ts.

export const AssetClassSchema = z.enum(["cash", "investments", "pension", "property", "vehicle", "other"]);
export type AssetClass = z.infer<typeof AssetClassSchema>;

/** Whether an account of a class is liquid when nobody says: cash and investments are. */
export const isLiquidClass = (assetClass: AssetClass): boolean => assetClass === "cash" || assetClass === "investments";

export const AssetMonthSchema = z.object({
  month: MonthSchema,
  /** At month end. */
  balance: NonNegativeMoneySchema,
  /** What was paid in, when the provider knows it. */
  costBasis: NonNegativeMoneySchema.optional(),
  /** True when no new value was recorded: the last one carried forward. */
  carried: z.boolean(),
});
export type AssetMonth = z.infer<typeof AssetMonthSchema>;

export const AssetAccountSchema = z.object({
  id: z.string().min(1),
  /** User data, shown as is. */
  name: z.string().min(1),
  class: AssetClassSchema,
  /** Can be spent or sold within a month without penalty. */
  liquid: z.boolean(),
  /** The months of the range from the account's first value on, up to the current one, without gaps. */
  series: z.array(AssetMonthSchema).min(1),
});
export type AssetAccount = z.infer<typeof AssetAccountSchema>;

export const assetBalances = defineContract({
  id: "asset-balances@1",
  kind: "query",
  cardinality: "multi",
  methods: { accounts: { input: MonthRangeSchema, output: z.array(AssetAccountSchema) } },
});
export type AssetBalances = typeof assetBalances;

export const NetWorthMonthSchema = z.object({
  month: MonthSchema,
  assets: NonNegativeMoneySchema,
  liabilities: NonNegativeMoneySchema,
  /** `assets - liabilities`; may be negative. */
  netWorth: MoneySchema,
  byClass: z.array(z.object({ class: AssetClassSchema, amount: NonNegativeMoneySchema })),
});
export type NetWorthMonth = z.infer<typeof NetWorthMonthSchema>;

export const netWorthSeries = defineContract({
  id: "net-worth-series@1",
  kind: "query",
  cardinality: "single",
  methods: { series: { input: MonthRangeSchema, output: z.array(NetWorthMonthSchema) } },
});
export type NetWorthSeries = typeof netWorthSeries;

/** One row of `asset-balances.ingest@1`, without its `externalId`. */
export const AssetBalanceRowSchema = z.object({
  /** Matched by name, ignoring case and outer spaces; created if missing. */
  account: z.string().trim().min(1).max(100),
  /** For an account the row creates, as `liquid` is; one that exists keeps its own. */
  class: AssetClassSchema,
  /** Without it, what `isLiquidClass` says. */
  liquid: z.boolean().optional(),
  month: MonthSchema,
  balance: NonNegativeMoneySchema,
  costBasis: NonNegativeMoneySchema.optional(),
});
export type AssetBalanceRow = z.infer<typeof AssetBalanceRowSchema>;

export const assetBalancesIngest = defineIngestion("asset-balances.ingest@1");
export type AssetBalancesIngest = typeof assetBalancesIngest;
