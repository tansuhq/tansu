// What a conformance suite is (rule 20, docs/contracts/v1.md, Conventions):
// cases that run against a provider through a validating client. The suite
// supplies each case's synthetic fixture; the provider's factory seeds its
// storage from it and returns the client. No test framework is assumed: a
// provider's tests turn each case into a test, or call runConformance.

export class ConformanceError extends Error {
  override name = "ConformanceError";
}

export function expectThat(condition: boolean, message: string): asserts condition {
  if (!condition) throw new ConformanceError(message);
}

/** Resolves when `call` rejects with a contract error of `code`, as the core's and the harness's clients raise. */
export async function expectRejection(call: () => Promise<unknown>, code: string, message: string): Promise<void> {
  let error: unknown;
  try {
    await call();
  } catch (caught) {
    error = caught;
  }
  expectThat((error as { code?: unknown } | undefined)?.code === code, message);
}

export type ConformanceCase<Fixture = unknown, Client = unknown> = {
  name: string;
  fixture: Fixture;
  run(client: Client): Promise<void>;
};

export type ConformanceSuite<Fixture = unknown, Client = unknown> = {
  contractId: string;
  cases: readonly ConformanceCase<Fixture, Client>[];
};

export type ConformanceResult = { name: string; ok: boolean; error?: unknown };

/** Runs every case against a fresh client from `factory`; never throws. */
export async function runConformance<Fixture, Client>(
  suite: ConformanceSuite<Fixture, Client>,
  factory: (fixture: Fixture) => Client | Promise<Client>,
): Promise<ConformanceResult[]> {
  const results: ConformanceResult[] = [];
  for (const testCase of suite.cases) {
    try {
      await testCase.run(await factory(testCase.fixture));
      results.push({ name: testCase.name, ok: true });
    } catch (error) {
      results.push({ name: testCase.name, ok: false, error });
    }
  }
  return results;
}
