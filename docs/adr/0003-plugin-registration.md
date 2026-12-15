# 0003. Plugin registration: `definePlugin` plus a manifest in `package.json`

- Status: accepted
- Source: founding brief, D3
- Date: 2026-12-15

## Context

The core must know what a plugin is before it runs any of its code: to show it in the catalog, to check that the core version and the contracts it needs are available, and to refuse a broken plugin before a restart. At runtime it must hand each plugin a scoped API.

## Decision

- **Manifest.** The `"tansu"` field of the plugin's `package.json` declares `id`, `kind`, `provides`, `requires`, `optional`, `runtimes`, `configSchema`, `ui` and `migrations`. Compatibility with the core is the standard `engines.tansu` semver range. The schema is in [docs/plugin-api.md](../plugin-api.md#manifest).
- **Entry point.** The package's default export is `definePlugin({ setup(api) { … } })`. `setup` registers everything the plugin does through `api`: contract providers, routes, ingestion handlers, scheduled jobs, MCP tools and event listeners. It runs once per boot.
- `tansu plugin validate` (in `packages/cli`) checks a manifest and its referenced files. CI runs it on every standard plugin.

## Alternatives rejected

- **A class per plugin, registered by name** (Homebridge's `registerPlatform`). More ceremony for the same information, and the shape of a class is harder to version than one options object.
- **A separate `tansu.json`.** It would duplicate the name, version and engines that `package.json` already holds, and npm search would not see it.
- **A fully declarative plugin with no code.** It cannot hold domain logic; themes are the one kind that has no code ([ADR 0010](0010-theming.md)).

## Consequences

- The catalog, the validator and the install pipeline read manifests without executing plugin code.
- The `setup(api)` surface and the manifest schema are public: after the first release they follow semver, and a breaking change needs a human ([docs/process.md](../process.md#areas-that-need-a-human-merge)).
- A plugin cannot register anything after `setup` returns, so the core knows the full set of routes, jobs and contracts once boot completes.
