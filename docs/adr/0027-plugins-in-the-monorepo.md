# 0027. First-party plugins stay in the monorepo, behind the same boundary as third-party ones

- Status: accepted
- Source: the maintainer's decision at gate 1
- Date: 2026-12-16

## Context

[ADR 0013](0013-standard-plugins.md) puts the standard plugins in `plugins/<id>`, but does not say whether that is permanent, or what keeps them honest while they share a repository with the core. A plugin in the same workspace can import `@tansuhq/core` or a sibling plugin, and nothing fails: the code works in the image and breaks the moment the same plugin is installed from a registry, or runs against a core that changed underneath it. During M2 to M9 the SDK, the contracts and the plugins change together, often in one slice.

## Decision

- First-party plugins (the standard plugins and the toy and fixture plugins) live in this repository, each a separate npm package under `plugins/<id>` with its own `package.json` and `LICENSE`.
- A plugin's source imports only `@tansuhq/sdk`, `@tansuhq/contracts`, `@tansuhq/ui` (and its subpaths), React for custom pages, and its own declared third-party dependencies. It never imports `@tansuhq/core`, `@tansuhq/adapter-node`, an app, or another plugin. A gate in `npm run verify` enforces this on every directory in `plugins/`.
- The install path third parties use is proved by the e2e smoke test, which installs a fixture plugin from a registry; the standard plugins ship in the image, as `docs/plugin-api.md` says.
- A plugin moves to its own repository when the plugin API reaches 1.0 and the plugin has a maintainer outside this project, or when its release cadence must differ from the core's.

## Alternatives rejected

- **A repository per plugin now.** Each contract or SDK change would need a release of the SDK, then a pull request per plugin, while the API is still moving every week. The boundary it gives comes cheaper from the import gate.
- **Install the standard plugins from the registry at first boot.** It would make a fresh instance depend on the network and on npm being up, against [ADR 0016](0016-hostability.md), to test a path the e2e test already covers.

## Consequences

- One pull request can change a contract, its provider and its consumers, and one CI run checks them together.
- The import gate becomes a rule in the rules registry and a slice of M2.
- Licences stay per package ([ADR 0014](0014-licensing.md), [ADR 0026](0026-plugin-licence-exception.md)): the boundary also keeps AGPL core code out of plugins.
- Moving a plugin out later is a copy of one directory plus its history; nothing in the core refers to the plugin's location.
