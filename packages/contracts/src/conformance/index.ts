// @tansuhq/contracts/conformance: the suites every provider runs (rule 20).
import { greetingConformance } from "./greeting.ts";
import type { ConformanceSuite } from "./suite.ts";

export { greetingConformance } from "./greeting.ts";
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
  [greetingConformance].map((suite) => [suite.contractId, suite as ConformanceSuite]),
);

/** The suite for a contract id; a provider's tests name the id they provide. */
export function conformanceSuite(contractId: string): ConformanceSuite {
  const suite = SUITES.get(contractId);
  if (!suite) throw new Error(`no conformance suite for ${contractId}`);
  return suite;
}
