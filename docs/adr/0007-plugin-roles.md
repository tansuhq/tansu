# 0007. Five plugin roles

- Status: accepted
- Source: founding brief, D7
- Date: 2026-12-15

## Context

Without roles, any plugin may own any data and call anything, and neither the core nor a reviewer can say what a plugin is allowed to do. The roles also decide how the UI groups plugins and which checks apply.

## Decision

Every manifest declares one `kind`:

| Kind | Owns tables | Typical contracts | Examples |
|---|---|---|---|
| `domain` | yes: the data it is the system of record for | provides query contracts, accepts ingestion contracts | expenses, income, debts, investments, net-worth |
| `analysis` | its parameters only | requires query and rule contracts | fi |
| `connector` | sync state only | calls ingestion contracts; reads query contracts to mirror out; may provide market data | google-sheets, csv, yahoo-prices |
| `country-pack` | none | provides rule contracts | country-it |
| `theme` | none | none; data only ([ADR 0010](0010-theming.md)) | default |

A connector that provides external data no user owns, such as prices, may cache it in its own tables: the cache is sync state, rebuilt from the source.

## Alternatives rejected

- **No roles.** Every check would have to be written per plugin, and the catalog could not tell a theme from a database-owning plugin.
- **Finer roles** (provider, consumer, importer, exporter…). Most plugins are several of these at once; five kinds cover the standard set without forcing artificial splits.

## Consequences

- `tansu plugin validate` checks role constraints that can be checked statically: a theme has no entry point; a country pack ships no migrations; an analysis plugin's migrations create only parameter tables (by naming convention, reviewed).
- The catalog filters and groups by kind, and the install dialog shows the kind's capabilities.
