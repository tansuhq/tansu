# Architecture decision records

Each record states one decision: the context that forced it, the decision, the alternatives rejected and why, and the consequences. Records 0001–0020 come from the settled decisions of the [founding brief](../history/founding-brief.md) (D1–D20); 0021–0025 record the outcomes of the Phase 0 spikes, with their evidence; later records follow from the maintainer's decisions.

A record is never edited to say something new. To change a decision, write a new record that supersedes it, and set the old one's status to `superseded by NNNN`. Fixing a typo or a dead link is fine. An agent never supersedes a record on its own: if the evidence says a decision is wrong, it opens an issue labelled `needs-human` (see [docs/process.md](../process.md)).

| # | Decision | Source |
|---|---|---|
| [0001](0001-runtime.md) | Runtime: Docker, Node and SQLite, with a portable core | D1 |
| [0002](0002-plugin-install.md) | Plugins are installed at runtime from the UI | D2 |
| [0003](0003-plugin-registration.md) | Plugin registration: `definePlugin` plus a manifest in `package.json` | D3 |
| [0004](0004-trust-model.md) | Plugins are trusted, in-process code | D4 |
| [0005](0005-plugin-interop.md) | Plugins talk through typed, versioned contracts | D5 |
| [0006](0006-storage.md) | SQLite is the only system of record; plugins own prefixed tables and hand-written migrations | D6 |
| [0007](0007-plugin-roles.md) | Five plugin roles | D7 |
| [0008](0008-spreadsheets.md) | Spreadsheets through a connector with three modes | D8 |
| [0009](0009-plugin-ui.md) | Plugin UI is declarative by default, custom pages are ESM bundles | D9 |
| [0010](0010-theming.md) | Theming in three layers; themes are data | D10 |
| [0011](0011-users-and-auth.md) | Local accounts with roles, passkeys and API tokens | D11 |
| [0012](0012-audience.md) | International audience, one base currency, country packs | D12 |
| [0013](0013-standard-plugins.md) | The ten standard plugins | D13 |
| [0014](0014-licensing.md) | AGPL for the product, MIT for what plugin authors build on | D14 |
| [0015](0015-privacy.md) | No telemetry | D15 |
| [0016](0016-hostability.md) | Everything mutable under `/data` | D16 |
| [0017](0017-predecessor.md) | A new codebase; logic ported from kingyo under a scrub rule | D17 |
| [0018](0018-mcp.md) | The core serves MCP; plugins contribute read-only tools | D18 |
| [0019](0019-money-and-time.md) | Money in integer minor units; months as `YYYY-MM` | D19 |
| [0020](0020-delivery.md) | Two review gates, then small auto-merged PRs | D20 |
| [0021](0021-sqlite-driver.md) | SQLite driver: `node:sqlite` under Drizzle 1.0 | spike S1 |
| [0022](0022-runtime-plugin-install.md) | Runtime install: npm in the image, scan, lockfile rollback | spike S2 |
| [0023](0023-custom-page-loading.md) | Custom pages load through an import map with shared singletons | spike S3 |
| [0024](0024-declarative-spec.md) | The declarative UI spec | spike S4 |
| [0025](0025-google-auth-without-gcp.md) | Google Sheets without a GCP project: a service account, or a read-only Apps Script bridge | spike S5 |
| [0026](0026-plugin-licence-exception.md) | Plugins may carry any licence: an additional permission under AGPL section 7 | ADR 0014's open question |
| [0027](0027-plugins-in-the-monorepo.md) | First-party plugins stay in the monorepo, behind the same boundary as third-party ones | the maintainer, gate 1 |
| [0028](0028-custom-page-styles.md) | Custom pages ship their own scoped stylesheet | issue #59, the maintainer |
| [0029](0029-server-permission-profile.md) | The server runs under Node's permission model, and npm runs in the supervisor | issues #129 and #130, the maintainer |
| [0030](0030-mcp-sign-in.md) | An assistant signs in through Tansu's own OAuth server (superseded by 0031) | issue #333, the maintainer |
| [0031](0031-mcp-api-tokens-only.md) | Assistants use API tokens; Tansu has no OAuth server | the maintainer, after issue #333 |
| [0032](0032-second-folder-for-backups.md) | The server may also write to one folder for copies of its backups (adds a grant to 0029) | issue #349 |

## Template

```md
# NNNN. Title in sentence case

- Status: proposed | accepted | superseded by NNNN
- Source: where the decision came from
- Date: YYYY-MM-DD

## Context
## Decision
## Alternatives rejected
## Consequences
```
