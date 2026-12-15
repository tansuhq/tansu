# 0005. Plugins talk through typed, versioned contracts

- Status: accepted
- Source: founding brief, D5
- Date: 2026-12-15

## Context

The standard plugins depend on each other: FI needs expenses, income, net worth, liabilities and the country's tax rules; net worth sums the balances of several plugins; connectors write into domain plugins. Third-party plugins must be able to replace a standard one (a different expenses plugin, another country pack) without the consumers knowing.

## Decision

- A **contract** is an id with a major version (`monthly-expenses@1`), a TypeScript type, a zod schema validated at the boundary, and a conformance suite that providers run in their own tests. All of it lives in `@tansuhq/contracts` (MIT).
- Three kinds: **query** contracts that consumers read, **ingestion** contracts through which connectors write into domain plugins (upsert by `(source, external_id)`), and **rule** contracts: pure functions from country packs.
- A manifest declares `provides`, `requires` and `optional`. Each contract has a **cardinality**: `single` (exactly one active provider; with several installed, the admin picks one) or `multi` (every provider contributes and the consumer aggregates; a multi contract whose results can overlap declares a priority order).
- The core wires providers to consumers at boot. A missing `requires` disables the consumer and tells the admin which plugin to install; a missing `optional` degrades the feature and the UI says which part is unavailable.
- A breaking change means a new major id; a provider may serve `@1` and `@2` side by side during a transition. Before the first public release, contracts may change freely if every in-repo consumer moves in the same PR; after it, a breaking change needs a human.
- The only cross-plugin event in v1 is `contract.changed { contractId, months? }`. It carries no data: consumers drop caches on it.

The v1 contracts and their shapes are in [docs/contracts/v1.md](../contracts/v1.md).

## Alternatives rejected

- **Plugins import each other.** Versions couple at the package level, uninstalling a dependency breaks its importers at load time, and replacing a standard plugin means forking every consumer.
- **Shared tables.** No plugin owns the schema, so no plugin can migrate it.
- **An event bus that carries data.** Coupling becomes implicit, ordering and delivery guarantees become a design problem, and a consumer installed after the events were sent has no history.
- **GraphQL or another query language across plugins.** A large runtime and schema-stitching problem for what in-process calls already do.

## Consequences

- `@tansuhq/contracts` is a public surface under strict semver from the first release.
- Every provider's test suite imports the contract's conformance suite, so a third-party provider is tested against the same cases as the standard one.
- Validation at the boundary costs a zod parse per call. Query results are small at household scale; if a profile ever says otherwise, the core can validate in development and sample in production.
