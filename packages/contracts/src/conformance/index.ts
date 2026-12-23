// @tansuhq/contracts/conformance: the suites every provider runs (rule 20).

import { assetBalancesIngestConformance } from "./asset-balances-ingest.ts";
import { assetBalancesConformance } from "./assets.ts";
import { debtsIngestConformance } from "./debts-ingest.ts";
import { expenseTransactionsConformance, monthlyExpensesConformance } from "./expenses.ts";
import { expensesIngestConformance } from "./expenses-ingest.ts";
import { greetingConformance } from "./greeting.ts";
import { monthlyIncomeConformance } from "./income.ts";
import { incomeIngestConformance } from "./income-ingest.ts";
import { investmentsIngestConformance } from "./investments-ingest.ts";
import { liabilitiesConformance } from "./liabilities.ts";
import { netWorthSeriesConformance } from "./net-worth.ts";
import { priceHistoryConformance } from "./prices.ts";
import {
  capitalGainsTaxConformance,
  incomeTaxConformance,
  pensionFundRulesConformance,
  statePensionEstimateConformance,
} from "./rules.ts";
import type { ConformanceSuite } from "./suite.ts";

export { assetBalancesIngestConformance } from "./asset-balances-ingest.ts";
export {
  type AssetFixtureAccount,
  type AssetsFixture,
  assetBalancesConformance,
  assetsFixtureProvider,
  investmentBalancesConformance,
} from "./assets.ts";
export { debtsIngestConformance } from "./debts-ingest.ts";
export { type ExpensesFixture, expenseTransactionsConformance, monthlyExpensesConformance } from "./expenses.ts";
export { expensesIngestConformance } from "./expenses-ingest.ts";
export { greetingConformance } from "./greeting.ts";
export { type IncomeFixture, monthlyIncomeConformance } from "./income.ts";
export { incomeIngestConformance } from "./income-ingest.ts";
export { type IngestFixture, type IngestProbe, ingestionCases, type StoredRow } from "./ingestion.ts";
export { investmentsIngestConformance } from "./investments-ingest.ts";
export { type LiabilitiesFixture, liabilitiesConformance, liabilitiesFixtureProvider } from "./liabilities.ts";
export { type NetWorthFixture, netWorthSeriesConformance } from "./net-worth.ts";
export { type PriceProbe, type PricesFixture, priceHistoryConformance } from "./prices.ts";
export {
  capitalGainsTaxConformance,
  incomeTaxConformance,
  pensionFundRulesConformance,
  type RulesFixture,
  statePensionEstimateConformance,
} from "./rules.ts";
export {
  type ConformanceCase,
  ConformanceError,
  type ConformanceResult,
  type ConformanceSuite,
  expectRejection,
  expectThat,
  runConformance,
} from "./suite.ts";

const SUITES: ReadonlyMap<string, ConformanceSuite> = new Map(
  (
    [
      greetingConformance,
      expenseTransactionsConformance,
      monthlyExpensesConformance,
      expensesIngestConformance,
      monthlyIncomeConformance,
      incomeIngestConformance,
      liabilitiesConformance,
      debtsIngestConformance,
      assetBalancesConformance,
      netWorthSeriesConformance,
      assetBalancesIngestConformance,
      priceHistoryConformance,
      investmentsIngestConformance,
      incomeTaxConformance,
      capitalGainsTaxConformance,
      statePensionEstimateConformance,
      pensionFundRulesConformance,
    ] as unknown as ConformanceSuite[]
  ).map((suite) => [suite.contractId, suite]),
);

/** The suite for a contract id; a provider's tests name the id they provide. */
export function conformanceSuite(contractId: string): ConformanceSuite {
  const suite = SUITES.get(contractId);
  if (!suite) throw new Error(`no conformance suite for ${contractId}`);
  return suite;
}
