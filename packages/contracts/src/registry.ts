import type { ContractDefinition } from "./define.ts";
import { expenseTransactions, monthlyExpenses } from "./expenses.ts";
import { greeting } from "./greeting.ts";

/** Every contract the core knows, by id. Each milestone's contracts join it. */
export const CONTRACTS: ReadonlyMap<string, ContractDefinition> = new Map(
  ([greeting, expenseTransactions, monthlyExpenses] as ContractDefinition[]).map((contract) => [contract.id, contract]),
);
