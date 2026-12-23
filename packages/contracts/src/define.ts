import type { z } from "zod";

// A contract between plugins (ADR 0005): an id with its major version, a
// kind, a cardinality and, per method, zod schemas for the input and the
// output. The core validates both at the boundary on every call.

export type ContractKind = "query" | "ingestion" | "rule";
/** `single`: one active provider. `multi`: every provider answers, in priority order. */
export type Cardinality = "single" | "multi";

export type MethodSchemas = { input: z.ZodType; output: z.ZodType };

export type ContractDefinition<
  Id extends string = string,
  Methods extends Record<string, MethodSchemas> = Record<string, MethodSchemas>,
> = {
  readonly id: Id;
  readonly kind: ContractKind;
  readonly cardinality: Cardinality;
  /** A `multi` contract whose answers overlap: per call, the first provider with one that is not null wins. */
  readonly priority?: true;
  readonly methods: Readonly<Methods>;
};

/** What a provider implements: each method takes the parsed input and returns the output, or a promise of it. */
export type ContractImplementation<C extends ContractDefinition> = {
  [M in keyof C["methods"]]: (
    input: z.infer<C["methods"][M]["input"]>,
  ) => z.input<C["methods"][M]["output"]> | Promise<z.input<C["methods"][M]["output"]>>;
};

/** What a consumer calls on a `single` contract. */
export type SingleClient<C extends ContractDefinition> = {
  [M in keyof C["methods"]]: (input: z.input<C["methods"][M]["input"]>) => Promise<z.infer<C["methods"][M]["output"]>>;
};

/** What a consumer calls on a `multi` contract: one result per provider, in priority order. */
export type MultiClient<C extends ContractDefinition> = {
  [M in keyof C["methods"]]: (
    input: z.input<C["methods"][M]["input"]>,
  ) => Promise<{ provider: string; result: z.infer<C["methods"][M]["output"]> }[]>;
};

/** An answer and the provider it came from. */
export type Answer<T> = { provider: string; result: T };

/** What a consumer calls on a `multi` contract with `priority`: the first answer that is not null, or null. */
export type PriorityClient<C extends ContractDefinition> = {
  [M in keyof C["methods"]]: (
    input: z.input<C["methods"][M]["input"]>,
  ) => Promise<Answer<NonNullable<z.infer<C["methods"][M]["output"]>>> | null>;
};

const CONTRACT_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*@[1-9][0-9]*$/;
const METHOD = /^[a-z][A-Za-z0-9]*$/;

export function defineContract<const Id extends string, const Methods extends Record<string, MethodSchemas>>(
  definition: ContractDefinition<Id, Methods>,
): ContractDefinition<Id, Methods> {
  if (!CONTRACT_ID.test(definition.id)) throw new Error(`defineContract: "${definition.id}" is not name@major`);
  if (!["query", "ingestion", "rule"].includes(definition.kind))
    throw new Error(`defineContract: ${definition.id}: unknown kind ${definition.kind}`);
  if (!["single", "multi"].includes(definition.cardinality))
    throw new Error(`defineContract: ${definition.id}: unknown cardinality ${definition.cardinality}`);
  if (definition.priority && definition.cardinality !== "multi")
    throw new Error(`defineContract: ${definition.id}: only a multi contract has a priority`);
  const names = Object.keys(definition.methods);
  if (names.length === 0) throw new Error(`defineContract: ${definition.id}: a contract has at least one method`);
  for (const name of names) {
    if (!METHOD.test(name))
      throw new Error(`defineContract: ${definition.id}: "${name}" is not a camelCase method name`);
    const method = definition.methods[name];
    if (typeof method?.input?.safeParse !== "function" || typeof method.output?.safeParse !== "function")
      throw new Error(`defineContract: ${definition.id}.${name} needs zod input and output schemas`);
  }
  if (definition.kind === "ingestion" && names.sort().join() !== "ingest,release")
    throw new Error(`defineContract: ${definition.id}: an ingestion contract has two methods, ingest and release`);
  return Object.freeze({ ...definition, methods: Object.freeze({ ...definition.methods }) });
}
