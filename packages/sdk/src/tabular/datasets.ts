import {
  AssetBalanceRowSchema,
  AssetClassSchema,
  DebtScheduleRowSchema,
  ExpenseRowSchema,
  IncomeKindSchema,
  IncomeRowSchema,
  InvestmentKindSchema,
  InvestmentRowSchema,
  LiabilityKindSchema,
} from "@tansuhq/contracts";

// What a table can fill: the five ingestion contracts (docs/contracts/v1.md),
// as fields a person can point a column at.

export type FieldKind = "date" | "month" | "money" | "number" | "text" | "choice";
export type Field = {
  kind: FieldKind;
  /** A mapping without it cannot make a row. */
  required?: true;
  /** A `choice`'s codes. */
  choices?: readonly string[];
};

type RowSchema = {
  safeParse(value: unknown): { success: true } | { success: false; error: { issues: { path: PropertyKey[] }[] } };
};
export type Dataset = {
  contract: string;
  fields: Readonly<Record<string, Field>>;
  /** The field a row is about: without it, the row says nothing and is left out. */
  value: string;
  /** What makes a row the same one when its value changes; without it, its whole content does. */
  identity?: readonly string[];
  schema: RowSchema;
};

const text = { kind: "text" } as const;
const money = { kind: "money" } as const;
const required = { required: true } as const;

export const DATASETS = {
  expenses: {
    contract: "expenses.ingest@1",
    fields: {
      date: { kind: "date", ...required },
      amount: { ...money, ...required },
      category: { ...text, ...required },
      merchant: text,
      description: text,
    },
    value: "amount",
    schema: ExpenseRowSchema,
  },
  income: {
    contract: "income.ingest@1",
    fields: {
      month: { kind: "month", ...required },
      source: { ...text, ...required },
      amount: { ...money, ...required },
      kind: { kind: "choice", choices: IncomeKindSchema.options },
    },
    value: "amount",
    identity: ["month", "source"],
    schema: IncomeRowSchema,
  },
  balances: {
    contract: "asset-balances.ingest@1",
    fields: {
      month: { kind: "month", ...required },
      account: { ...text, ...required },
      class: { kind: "choice", choices: AssetClassSchema.options, ...required },
      balance: { ...money, ...required },
      costBasis: money,
    },
    value: "balance",
    identity: ["month", "account"],
    schema: AssetBalanceRowSchema,
  },
  investments: {
    contract: "investments.ingest@1",
    fields: {
      date: { kind: "date", ...required },
      symbol: { ...text, ...required },
      exchange: text,
      isin: text,
      // Without it, the sign of the quantity tells a purchase from a sale.
      kind: { kind: "choice", choices: InvestmentKindSchema.options },
      quantity: { kind: "number" },
      // One of the two: what the trade was worth, or the price of one unit.
      amount: money,
      price: { kind: "number" },
      fees: money,
    },
    value: "amount",
    schema: InvestmentRowSchema,
  },
  debts: {
    contract: "debts.ingest@1",
    fields: {
      month: { kind: "month", ...required },
      liability: { ...text, ...required },
      kind: { kind: "choice", choices: LiabilityKindSchema.options, ...required },
      balance: { ...money, ...required },
      payment: money,
      interest: money,
    },
    value: "balance",
    identity: ["month", "liability"],
    schema: DebtScheduleRowSchema,
  },
} as const satisfies Record<string, Dataset>;

export type DatasetId = keyof typeof DATASETS;
export const DATASET_IDS = Object.keys(DATASETS) as DatasetId[];
export const datasetOf = (id: DatasetId): Dataset => DATASETS[id];
