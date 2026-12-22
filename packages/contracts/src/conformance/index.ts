// @tansuhq/contracts/conformance: the suites every provider runs (rule 20).

import { expenseTransactionsConformance, monthlyExpensesConformance } from "./expenses.ts";
import { expensesIngestConformance } from "./expenses-ingest.ts";
import { greetingConformance } from "./greeting.ts";
import { monthlyIncomeConformance } from "./income.ts";
import { incomeIngestConformance } from "./income-ingest.ts";
import type { ConformanceSuite } from "./suite.ts";

export { type ExpensesFixture, expenseTransactionsConformance, monthlyExpensesConformance } from "./expenses.ts";
export { expensesIngestConformance } from "./expenses-ingest.ts";
export { greetingConformance } from "./greeting.ts";
export { type IncomeFixture, monthlyIncomeConformance } from "./income.ts";
export { incomeIngestConformance } from "./income-ingest.ts";
export { type IngestFixture, type IngestProbe, ingestionCases, type StoredRow } from "./ingestion.ts";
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
    ] as unknown as ConformanceSuite[]
  ).map((suite) => [suite.contractId, suite]),
);

/** The suite for a contract id; a provider's tests name the id they provide. */
export function conformanceSuite(contractId: string): ConformanceSuite {
  const suite = SUITES.get(contractId);
  if (!suite) throw new Error(`no conformance suite for ${contractId}`);
  return suite;
}
