# 0002. Plugins are installed at runtime from the UI

- Status: accepted
- Source: founding brief, D2
- Date: 2026-12-15

## Context

The product promise is "add a drawer for anything": a household admin should add a plugin from a catalog in the UI, the way Homebridge users add accessory plugins, without a shell, a rebuild or a new image. The standard plugins ship in the image; everything else arrives later.

## Decision

- An admin installs, upgrades or removes a third-party plugin from Settings → Plugins. The server runs `npm install --prefix /data/plugins --ignore-scripts <package>@<exact version>`, checks the result, takes a backup and restarts the server process. Migrations run and the plugin loads on the next boot.
- `/data/plugins` is an npm prefix with its own `package.json` and `package-lock.json`, so installed plugins survive an image upgrade and the lockfile pins every integrity hash.
- A supervisor process restarts the server and owns safe mode: when a plugin change stops the server from becoming ready, it rolls back to the previous lockfile.
- On the future Cloudflare target, an install is a commit to the user's repository plus a rebuild. v1 does not build this.

The mechanics (npm in the image, the native-code scan, rollback) are in [ADR 0022](0022-runtime-plugin-install.md); the pipeline is in [docs/plugin-api.md](../plugin-api.md#install-upgrade-and-removal).

## Alternatives rejected

- **Plugins baked into the image.** Every new plugin means building and running a custom image: not something a household admin does.
- **Hot loading without a restart.** Unloading a plugin means tearing down its routes, scheduled jobs, contract registrations and module cache, and Node cannot unload an ES module. A restart takes seconds and leaves no half-unloaded state.
- **A registry run by the project.** npm already hosts packages, versions, integrity hashes and search. A project registry would cost money and moderation time, and would make the project a service operator, which [ADR 0015](0015-privacy.md) avoids.

## Consequences

- The runtime image keeps npm ([ADR 0022](0022-runtime-plugin-install.md) measures the cost).
- Installing a plugin interrupts the server for a few seconds. The UI says so before the admin confirms.
- The install is a supply-chain boundary and its pipeline needs a human merge ([docs/process.md](../process.md#areas-that-need-a-human-merge)).
- A catalog lists npm packages with the keyword `tansu-plugin` and marks those in the human-curated `verified.json`.
