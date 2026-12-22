import type { ContractDefinition } from "./define.ts";
import { expensesIngest, expenseTransactions, monthlyExpenses } from "./expenses.ts";
import { greeting } from "./greeting.ts";

/** Every contract the core knows, by id. Each milestone's contracts join it. */
export const CONTRACTS: ReadonlyMap<string, ContractDefinition> = new Map(
  ([greeting, expenseTransactions, monthlyExpenses, expensesIngest] as ContractDefinition[]).map((contract) => [
    contract.id,
    contract,
  ]),
);
