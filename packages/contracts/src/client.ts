import type { ContractDefinition, ContractImplementation } from "./define.ts";

// A consumer's view of one provider, validating at the boundary as the core
// does (docs/contracts/v1.md, Conventions): bad input never reaches the
// provider, bad output never reaches the consumer. The core's broker adds
// logging and provider selection; tests and the SDK's harness use this one.

/**
 * A contract call that failed at the boundary. The core's broker and this
 * client throw the same class, so a consumer handles failures the same way
 * on a server and in the SDK's harness.
 */
export class ContractError extends Error {
  constructor(
    readonly code: "invalid_input" | "invalid_output" | "provider_failed",
    readonly contractId: string,
    readonly method: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(`${contractId}.${method}: ${message}`, options);
    this.name = "ContractError";
  }
}

/** Where a value failed its schema: paths only, never values, which may be financial data (rule 29). */
export const issuePaths = (error: { issues: { path: PropertyKey[] }[] }) =>
  [...new Set(error.issues.map((issue) => issue.path.map(String).join(".") || "(root)"))].slice(0, 10);

/**
 * A client for `contract` backed by one implementation. A `multi` contract
 * answers with a one-element list tagged with `provider`.
 */
export function validatingClient<C extends ContractDefinition>(
  contract: C,
  implementation: ContractImplementation<C>,
  provider: string,
): Record<string, (input: unknown) => Promise<unknown>> {
  const call = async (method: string, input: unknown) => {
    const schemas = contract.methods[method] as ContractDefinition["methods"][string];
    const parsedInput = schemas.input.safeParse(input);
    if (!parsedInput.success)
      throw new ContractError(
        "invalid_input",
        contract.id,
        method,
        `invalid input at ${issuePaths(parsedInput.error).join(", ")}`,
      );
    let output: unknown;
    try {
      output = await (implementation[method] as (input: unknown) => unknown)(parsedInput.data);
    } catch (error) {
      throw new ContractError("provider_failed", contract.id, method, `the provider ${provider} failed`, {
        cause: error,
      });
    }
    const parsedOutput = schemas.output.safeParse(output);
    if (!parsedOutput.success)
      throw new ContractError(
        "invalid_output",
        contract.id,
        method,
        `the provider ${provider} returned invalid output`,
      );
    return parsedOutput.data;
  };
  return Object.freeze(
    Object.fromEntries(
      Object.keys(contract.methods).map((method) => [
        method,
        contract.cardinality === "single"
          ? (input: unknown) => call(method, input)
          : async (input: unknown) => [{ provider, result: await call(method, input) }],
      ]),
    ),
  );
}
