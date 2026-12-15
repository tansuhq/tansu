# 0006. SQLite is the only system of record; plugins own prefixed tables and hand-written migrations

- Status: accepted
- Source: founding brief, D6
- Date: 2026-12-15

## Context

Every plugin stores data, the core stores users, settings and plugin state, and all of it must survive upgrades, uninstalls and restores. Migrations are where data gets lost: a generated migration that rebuilds a SQLite table, or an edited migration that ran differently on two machines.

## Decision

- **SQLite is the only system of record**, in WAL mode, at `/data/tansu.sqlite`. Caches may live elsewhere; nothing authoritative does.
- **Ownership by prefix.** Each plugin's tables carry its id as prefix (`expenses_transactions`); core tables use `_tansu_`. A plugin reads and writes only its own tables; other plugins' data comes through contracts ([ADR 0005](0005-plugin-interop.md)). SQLite cannot enforce this, so the SDK's test harness and CI check it statically for the standard plugins, and the docs state it as a rule for the rest.
- **Hand-written SQL migrations**, append-only, numbered per plugin (`migrations/0001_create_transactions.sql`). The core records `(plugin_id, migration_id, checksum)` in `_tansu_migrations` and refuses to boot when a shipped migration's checksum changed. The dialect is SQLite's, which D1 also speaks.
- **Drizzle is the query layer**, not the migration tool. A hook blocks `drizzle-kit generate`; a CI script checks numbering and checksums.
- **Optimistic concurrency.** Every editable row has a `version` column; a write with a stale version answers 409.
- **Rows from a connector** carry `source` and `external_id`, are read-only in the UI, and their edit button opens the source.
- Uninstalling a plugin keeps its tables. "Purge data" is a separate, explicit action preceded by a backup.

## Alternatives rejected

- **drizzle-kit generated migrations.** On SQLite many schema changes become "create a new table, copy, drop the old one", generated without anyone reading them, and generation assumes one schema owner per database, not ten plugins.
- **An ORM with its own migration engine** (Prisma). A native query engine and a code-generation step, both at odds with runtime plugin installs.
- **A database file per plugin** (`ATTACH DATABASE`). Backups and transactions across files get harder, and D1 has no `ATTACH`.
- **Key-value storage per plugin.** The dashboards are aggregations by month, category and account: exactly what SQL does well.

## Consequences

- A schema change is two files: the SQL migration and the Drizzle table definition that mirrors it. A test in each plugin applies the migrations to an empty database and compares the result with the Drizzle schema.
- A migration that drops or rewrites user data needs a human merge.
- Uninstalled plugins leave tables behind until purged; Settings lists them with their size.
