# Architecture overview

Tansu is a self-hosted personal finance dashboard built as a small core that hosts plugins. One instance serves one household. This page shows how the parts fit; each decision has its record in [`docs/adr/`](../adr/README.md).

## Principles

In priority order:

1. **Financial data stays with the user.** The project never receives it: no telemetry, no service run by the project ([ADR 0015](../adr/0015-privacy.md)).
2. **The core knows nothing about finance.** Expenses, debts, investments and FI are plugins, the standard ones included ([ADR 0007](../adr/0007-plugin-roles.md)).
3. **Spreadsheets are first-class.** Tansu reads the user's own sheet layout instead of asking them to adopt one ([ADR 0008](../adr/0008-spreadsheets.md)).
4. **Installing is one `docker run`**, and upgrades never lose data or installed plugins ([ADR 0016](../adr/0016-hostability.md)).
5. **International by design:** English codebase, translatable UI, one base currency per instance, country rules in country packs ([ADR 0012](../adr/0012-audience.md)).

## Processes

```
docker run ─► supervisor (apps/server)
                 │ spawns, polls /ready, restarts, owns safe mode
                 ▼
              server process
                 ├─ Hono app
                 │   ├─ /health, /ready
                 │   ├─ /api/_tansu/…          core: auth, users, settings, plugins, backups
                 │   ├─ /api/p/<plugin-id>/…   each plugin's routes
                 │   ├─ /mcp                   MCP over streamable HTTP
                 │   ├─ /plugins/<id>/<ver>/…  custom-page bundles and plugin assets
                 │   └─ /*                     the SPA shell (apps/web build)
                 ├─ plugin host: loads plugins, wires contracts, runs schedules
                 └─ SQLite (node:sqlite, WAL) ─► /data/tansu.sqlite
```

The supervisor is a few hundred lines with no plugin code in it: if a plugin crashes the server, the supervisor survives to roll it back ([ADR 0022](../adr/0022-runtime-plugin-install.md)). It starts the server under Node's permission model and runs npm for it over the IPC channel, because the server may not start processes ([ADR 0029](../adr/0029-server-permission-profile.md)).

## Packages

npm workspaces. Licences per [ADR 0014](../adr/0014-licensing.md).

| Path | Role | Licence | Runtime |
|---|---|---|---|
| `apps/server` | Node entry: supervisor, Hono app, static SPA, Dockerfile | AGPL-3.0 | Node only |
| `apps/web` | React SPA shell: layout, sidebar, Home grid, Settings, declarative renderer | AGPL-3.0 | browser |
| `packages/core` | plugin host, contract registry, event bus, migrations runner, auth, settings, scheduler | AGPL-3.0 | portable |
| `packages/adapter-node` | SQLite driver, filesystem, process control, password hashing | AGPL-3.0 | Node only |
| `packages/sdk` | `definePlugin`, host API types, plugin test harness | MIT | portable |
| `packages/contracts` | contract types, zod schemas, conformance suites, money helpers | MIT | portable |
| `packages/ui` (`@tansuhq/ui`) | tokens, components, chart wrapper, declarative-spec schemas, the connectors' mapping wizard | MIT | browser |
| `packages/cli` | `tansu plugin validate`, `tansu theme check` | MIT | Node only |
| `packages/create-tansu-plugin` | `npm create tansu-plugin`: the plugin template and the command that copies it | MIT | Node only |
| `plugins/<id>` | the ten standard plugins ([ADR 0013](../adr/0013-standard-plugins.md)), and two greeting toys that only the tests use | AGPL-3.0 | portable |
| `themes/default` | the default theme | MIT | data only |

**Portable** means Web APIs only: no `node:*` import. A Biome rule and a bundling test enforce it, so a Cloudflare Workers + D1 target stays possible in v2 ([ADR 0001](../adr/0001-runtime.md)). Platform services reach portable code through adapter interfaces defined in `packages/core`.

Dependencies point one way: `apps` → `core` → `sdk`, `contracts`; plugins depend only on `sdk`, `contracts` and, for custom pages, `ui`. No plugin imports another plugin or the core.

## Boot

1. Validate `TANSU_*` configuration with zod; exit with the variable's name on error.
2. Open `/data/tansu.sqlite`, set the PRAGMAs ([ADR 0021](../adr/0021-sqlite-driver.md)), apply core migrations.
3. Discover plugins: the standard ones bundled in the image, then the packages in `/data/plugins`. Read each manifest without running plugin code; reject those whose `engines.tansu` excludes this core.
4. Back up the database if any plugin has a pending migration; verify the checksums of every applied migration; apply pending ones, plugin by plugin, each in a transaction.
5. Import each plugin and call its `setup(api)`. Collect providers, routes, ingestion handlers, jobs, MCP tools and listeners.
6. **Resolve contracts:** pick the active provider of each `single` contract (the admin's choice, or the only one installed), order `multi` providers, disable consumers whose `requires` are missing, mark degraded features for missing `optional`.
7. Mount routes, start the scheduler, answer `/ready`.

A failure in steps 3–5 for a third-party plugin disables that plugin and records why; the server still becomes ready. A failure that kills the process is the supervisor's business.

## How data moves

```
connector (google-sheets, csv)            yahoo-prices
   │ ingestion contracts                    │ provides price-history@1
   ▼  expenses.ingest@1, …                  ▼
domain plugins ──── query contracts ────► analysis plugins (fi)
(expenses, income,   monthly-expenses@1,      ▲
 debts, investments, asset-balances@1, …      │ rule contracts
 net-worth)                                   │ income-tax@1, …
   │                                       country pack (country-it)
   └─ own tables in SQLite (prefixed)
```

- A **domain** plugin is the system of record for its data and owns its tables. It answers query contracts and accepts ingestion contracts.
- A **connector** writes through ingestion contracts, never into tables. Rows it writes carry `source` and `external_id` and are read-only in the UI.
- An **analysis** plugin reads query and rule contracts and stores only its parameters.
- After a write, the provider emits `contract.changed { contractId, months? }`; consumers drop their caches. The event carries no data.

The contract shapes are in [contracts/v1.md](../contracts/v1.md); the API a plugin sees is in [plugin-api.md](../plugin-api.md).

## The browser side

The shell renders the sidebar from every plugin's nav entries, Home from the widgets the user chose, and Settings with a form generated from each plugin's `config.schema.json`. A plugin page is either a declarative spec the shell renders ([ui/declarative-spec.md](../ui/declarative-spec.md)) or a custom page: an ESM bundle that imports React and `@tansuhq/ui` through the shell's import map ([ADR 0023](../adr/0023-custom-page-loading.md)). Everything aesthetic comes from theme tokens ([theming.md](../theming.md)).

## Storage

```
/data
  tansu.sqlite        system of record: core tables (_tansu_*) and plugin tables (<id>_*)
  plugins/            npm prefix: package.json, package-lock.json, node_modules, .npm-cache, .previous/
  backups/            VACUUM INTO snapshots
```

Migrations are hand-written SQL, append-only, checksummed ([ADR 0006](../adr/0006-storage.md)). Money is an integer in minor units; months are `YYYY-MM` ([ADR 0019](../adr/0019-money-and-time.md)).

## Security in one paragraph

Local accounts with roles, passkeys and scoped API tokens; strict CSP; JSON-only, same-origin writes. Installed plugins are trusted code with the core's privileges, so the install path is the boundary: admin only, no lifecycle scripts, no native code, exact versions with integrity hashes, a backup and a rollback. Details in [security-model.md](../security-model.md).
