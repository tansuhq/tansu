import { type ContractDefinition, ContractError, firstAnswer, issuePaths, MonthSchema } from "@tansuhq/contracts";
import type { ContractChanged, PluginManifest } from "@tansuhq/sdk";

// One class for every contract failure, shared with the SDK's harness (M2-28).
export { ContractError };

// Contract resolution and the contract.changed event (ADR 0005,
// docs/contracts/v1.md, Conventions). Providers register during setup; the
// loader resolves once every plugin has set up; consumers call through
// clients that validate every input and output at the boundary.

type Implementation = Record<string, (input: unknown) => unknown>;
export type Provider = { pluginId: string; source: "standard" | "installed"; implementation: Implementation };

/** The admin's choices: the active provider of a single contract, the order of a multi one. */
export type ContractChoices = { single?: Record<string, string>; order?: Record<string, string[]> };

type Listener = { pluginId: string; listener: (payload: ContractChanged) => unknown };

export class ContractBroker {
  readonly #contracts: ReadonlyMap<string, ContractDefinition>;
  readonly #log: (line: string) => void;
  readonly #providers = new Map<string, Provider[]>();
  #resolved: Map<string, Provider[]> | null = null;
  #choices: ContractChoices = {};
  readonly #listeners: Listener[] = [];
  readonly warnings: string[] = [];

  constructor(contracts: ReadonlyMap<string, ContractDefinition>, log: (line: string) => void) {
    this.#contracts = contracts;
    this.#log = log;
  }

  definition(contractId: string): ContractDefinition | undefined {
    return this.#contracts.get(contractId);
  }

  /** Called by `api.provide` and `api.ingest` during setup. Throws on anything the manifest does not allow. */
  register(
    plugin: { id: string; source: Provider["source"]; manifest: PluginManifest },
    contractId: string,
    implementation: unknown,
    via: "provide" | "ingest",
  ): void {
    if (!plugin.manifest.provides?.includes(contractId))
      throw new Error(`${plugin.id}: ${contractId} is not in the manifest's provides`);
    const contract = this.#contracts.get(contractId);
    if (!contract) throw new Error(`${plugin.id}: ${contractId} is not a contract this core knows`);
    if (contract.cardinality === "single" && plugin.manifest.optional?.includes(contractId))
      throw new Error(`${plugin.id}: ${contractId} has a single provider: it cannot be in both provides and optional`);
    if ((contract.kind === "ingestion") !== (via === "ingest"))
      throw new Error(
        `${plugin.id}: ${contractId} is ${contract.kind === "ingestion" ? "an ingestion contract: use api.ingest" : `a ${contract.kind} contract: use api.provide`}`,
      );
    const methods = via === "ingest" ? { ingest: implementation } : implementation;
    if (typeof methods !== "object" || methods === null)
      throw new Error(`${plugin.id}: ${contractId}: the implementation is not an object`);
    for (const name of Object.keys(contract.methods))
      if (typeof (methods as Record<string, unknown>)[name] !== "function")
        throw new Error(`${plugin.id}: ${contractId}: method ${name} is missing`);
    const list = this.#providers.get(contractId) ?? [];
    if (list.some((p) => p.pluginId === plugin.id)) throw new Error(`${plugin.id}: ${contractId} is provided twice`);
    list.push({ pluginId: plugin.id, source: plugin.source, implementation: methods as Implementation });
    this.#providers.set(contractId, list);
  }

  /** Drops everything a disabled plugin registered. */
  forget(pluginId: string): void {
    for (const [id, list] of this.#providers)
      this.#providers.set(
        id,
        list.filter((p) => p.pluginId !== pluginId),
      );
    for (let i = this.#listeners.length - 1; i >= 0; i--)
      if (this.#listeners[i]?.pluginId === pluginId) this.#listeners.splice(i, 1);
  }

  providers(contractId: string): readonly Provider[] {
    return this.#providers.get(contractId) ?? [];
  }

  listen(pluginId: string, listener: Listener["listener"]): void {
    this.#listeners.push({ pluginId, listener });
  }

  /**
   * Fixes each contract's providers: standard plugins first, then by plugin
   * id, unless the admin chose. A single contract keeps one; with several
   * and no choice, the first wins and a warning names the others.
   */
  resolve(choices: ContractChoices = {}): void {
    this.#choices = choices;
    const resolved = new Map<string, Provider[]>();
    for (const [contractId, list] of this.#providers) {
      if (list.length === 0) continue;
      const contract = this.#contracts.get(contractId) as ContractDefinition;
      const ordered = [...list].sort(
        (a, b) =>
          Number(a.source !== "standard") - Number(b.source !== "standard") || a.pluginId.localeCompare(b.pluginId),
      );
      if (contract.cardinality === "single") {
        const chosen = ordered.find((p) => p.pluginId === choices.single?.[contractId]);
        if (!chosen && ordered.length > 1) {
          const warning = `${contractId} has ${ordered.length} providers (${ordered.map((p) => p.pluginId).join(", ")}) and no admin choice; using ${ordered[0]?.pluginId}`;
          this.warnings.push(warning);
          this.#log(
            JSON.stringify({ level: "warn", message: "contract has several providers", contract: contractId, warning }),
          );
        }
        resolved.set(contractId, [chosen ?? (ordered[0] as Provider)]);
      } else {
        const order = choices.order?.[contractId] ?? [];
        const rank = (p: Provider) => (order.includes(p.pluginId) ? order.indexOf(p.pluginId) : order.length);
        resolved.set(
          contractId,
          ordered
            .map((p, i) => ({ p, i }))
            .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
            .map(({ p }) => p),
        );
      }
    }
    this.#resolved = resolved;
  }

  /** The contracts with a priority that several plugins provide, each with its providers' ids in order. */
  priorities(): { contract: string; providers: string[] }[] {
    return [...(this.#resolved ?? [])]
      .filter(([id, list]) => list.length > 1 && this.#contracts.get(id)?.priority)
      .map(([contract, list]) => ({ contract, providers: list.map((p) => p.pluginId) }))
      .sort((a, b) => a.contract.localeCompare(b.contract));
  }

  /** Changes a contract's order while the plugins run: the next call follows it, and consumers drop what they cached. */
  reorder(contractId: string, order: readonly string[]): void {
    this.resolve({ ...this.#choices, order: { ...this.#choices.order, [contractId]: [...order] } });
    this.#deliver(Object.freeze({ contractId }));
  }

  /** The client `api.contracts.get` returns: null for a missing optional contract. */
  client(plugin: { id: string; manifest: PluginManifest }, contractId: string): unknown {
    const declared = [...(plugin.manifest.requires ?? []), ...(plugin.manifest.optional ?? [])];
    if (!declared.includes(contractId))
      throw new Error(`${plugin.id}: ${contractId} is not in the manifest's requires or optional`);
    if (!this.#resolved) throw new Error(`${plugin.id}: contracts are resolved after every plugin's setup`);
    const contract = this.#contracts.get(contractId);
    if (!contract || !this.#resolved.get(contractId)?.length) return null;
    // Read at each call: an admin can change the order while a consumer holds its client.
    const providers = () => this.#resolved?.get(contractId) ?? [];
    const call = (provider: Provider, method: string, input: unknown) => this.#call(contract, provider, method, input);
    return Object.freeze(
      Object.fromEntries(
        Object.keys(contract.methods).map((method) => [
          method,
          contract.cardinality === "single"
            ? (input: unknown) => call(providers()[0] as Provider, method, input)
            : contract.priority
              ? (input: unknown) => {
                  const ordered = providers();
                  return firstAnswer(
                    ordered.map((p) => p.pluginId),
                    (index) => call(ordered[index] as Provider, method, input),
                  );
                }
              : (input: unknown) =>
                  Promise.all(
                    providers().map(async (provider) => ({
                      provider: provider.pluginId,
                      result: await call(provider, method, input),
                    })),
                  ),
        ]),
      ),
    );
  }

  async #call(contract: ContractDefinition, provider: Provider, method: string, input: unknown): Promise<unknown> {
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
      output = await (provider.implementation[method] as (input: unknown) => unknown)(parsedInput.data);
    } catch (error) {
      this.#log(
        JSON.stringify({
          level: "error",
          message: "contract provider failed",
          plugin: provider.pluginId,
          contract: contract.id,
          method,
          error: error instanceof Error ? error.name : typeof error,
        }),
      );
      throw new ContractError("provider_failed", contract.id, method, `the provider ${provider.pluginId} failed`, {
        cause: error,
      });
    }
    const parsedOutput = schemas.output.safeParse(output);
    if (!parsedOutput.success) {
      // Paths only: the values may be financial data (rule 29).
      this.#log(
        JSON.stringify({
          level: "error",
          message: "contract provider returned invalid output",
          plugin: provider.pluginId,
          contract: contract.id,
          method,
          paths: issuePaths(parsedOutput.error),
        }),
      );
      throw new ContractError(
        "invalid_output",
        contract.id,
        method,
        `the provider ${provider.pluginId} returned invalid output`,
      );
    }
    return parsedOutput.data;
  }

  /**
   * `api.emit("contract.changed", …)` for a contract the plugin provides.
   * Listeners run after the call returns, each on its own: one that throws
   * is logged and the others still run. They receive the id and the months,
   * nothing else.
   */
  emit(plugin: { id: string; manifest: PluginManifest }, payload: ContractChanged): void {
    if (!this.#resolved) throw new Error(`${plugin.id}: emit is available after every plugin's setup`);
    const contractId = payload?.contractId;
    if (!plugin.manifest.provides?.includes(contractId))
      throw new Error(`${plugin.id}: can only announce changes to contracts it provides, not ${contractId}`);
    if (
      payload.months !== undefined &&
      !(Array.isArray(payload.months) && payload.months.every((m) => MonthSchema.safeParse(m).success))
    )
      throw new Error(`${plugin.id}: months must be YYYY-MM strings`);
    const event: ContractChanged = Object.freeze(
      payload.months === undefined
        ? { contractId }
        : { contractId, months: Object.freeze([...payload.months]) as string[] },
    );
    this.#deliver(event);
  }

  #deliver(event: ContractChanged): void {
    for (const { pluginId, listener } of [...this.#listeners])
      queueMicrotask(() => {
        Promise.resolve()
          .then(() => listener(event))
          .catch((error: unknown) =>
            this.#log(
              JSON.stringify({
                level: "error",
                message: "contract.changed listener failed",
                plugin: pluginId,
                contract: event.contractId,
                error: error instanceof Error ? error.name : typeof error,
              }),
            ),
          );
      });
  }
}
