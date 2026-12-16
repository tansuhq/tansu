import type { ContractDefinition, ContractImplementation } from "./define.ts";

// A consumer's view of one provider, validating at the boundary as the core
// does (docs/contracts/v1.md, Conventions): bad input never reaches the
// provider, bad output never reaches the consumer. The core's broker adds
// logging and provider selection; tests and the SDK's harness use this one.

export class ContractCallError extends Error {
  constructor(
    readonly code: "invalid_input" | "invalid_output",
    readonly contractId: string,
    readonly method: string,
  ) {
    super(`${contractId}.${method}: ${code.replace("_", " ")}`);
    this.name = "ContractCallError";
  }
}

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
    if (!parsedInput.success) throw new ContractCallError("invalid_input", contract.id, method);
    const output = await (implementation[method] as (input: unknown) => unknown)(parsedInput.data);
    const parsedOutput = schemas.output.safeParse(output);
    if (!parsedOutput.success) throw new ContractCallError("invalid_output", contract.id, method);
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
