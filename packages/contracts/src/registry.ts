import type { ContractDefinition } from "./define.ts";
import { greeting } from "./greeting.ts";

/** Every contract the core knows, by id. Each milestone's contracts join it. */
export const CONTRACTS: ReadonlyMap<string, ContractDefinition> = new Map(
  [greeting].map((contract) => [contract.id, contract as ContractDefinition]),
);
