import { assetBalances, assetBalancesIngest, netWorthSeries } from "./assets.ts";
import type { ContractDefinition } from "./define.ts";
import { expensesIngest, expenseTransactions, monthlyExpenses } from "./expenses.ts";
import { greeting } from "./greeting.ts";
import { incomeIngest, monthlyIncome } from "./income.ts";
import { investmentsIngest, priceHistory } from "./investments.ts";
import { debtsIngest, liabilities } from "./liabilities.ts";
import { capitalGainsTax, incomeTax, pensionFundRules, statePensionEstimate } from "./rules.ts";

/** Every contract the core knows, by id. Each milestone's contracts join it. */
export const CONTRACTS: ReadonlyMap<string, ContractDefinition> = new Map(
  (
    [
      greeting,
      expenseTransactions,
      monthlyExpenses,
      expensesIngest,
      monthlyIncome,
      incomeIngest,
      liabilities,
      debtsIngest,
      assetBalances,
      netWorthSeries,
      assetBalancesIngest,
      priceHistory,
      investmentsIngest,
      incomeTax,
      capitalGainsTax,
      statePensionEstimate,
      pensionFundRules,
    ] as ContractDefinition[]
  ).map((contract) => [contract.id, contract]),
);
