# Rules registry

Every project rule, numbered, with the gate that enforces it. A rule that no gate can hold says so and lives in prose; everything else becomes a test, a lint rule, a hook or a CI check ([ADR 0020](../adr/0020-delivery.md)).

Numbers are stable and never reused. A retired rule keeps its row with status `retired` and the reason. Code that implements a gate names its rule in a comment (`rule 6, docs/architecture/rules-registry.md`), so a search for the number finds the gate.

Status: **active** (enforced now), **planned** (the gate arrives with the milestone named), **prose** (no gate can hold it).

| # | Rule | Gate | Status |
|---|---|---|---|
| 1 | Nobody commits or pushes to `main`. | Hook [`guards/main-branch.mjs`](../../.claude/hooks/guards/main-branch.mjs); the ruleset on `main` | active (hook); ruleset is maintainer setup |
| 2 | Merges happen only through auto-merge, except a `clean` Dependabot minor or patch PR with a pinned head SHA. | Hook [`guards/merge.mjs`](../../.claude/hooks/guards/merge.mjs), failing closed; the ruleset on `main` | active |
| 3 | Migrations are hand-written SQL; `drizzle-kit generate` never runs. | Hook [`guards/drizzle.mjs`](../../.claude/hooks/guards/drizzle.mjs) | active |
| 4 | Every relative link, anchor and image in Markdown resolves; every path cited in `CLAUDE.md`, `AGENTS.md` and `.claude/` exists. | [`scripts/check-docs.mjs`](../../scripts/check-docs.mjs) in `verify`; hook [`post-edit-docs.mjs`](../../.claude/hooks/post-edit-docs.mjs) after edits | active |
| 5 | PR titles follow Conventional Commits (types, kebab-case scope, lower-case imperative, ≤ 72 characters). | [`scripts/check-pr-title.mjs`](../../scripts/check-pr-title.mjs), job `PR title` | active |
| 6 | Every non-merge commit is signed off by its author (DCO). | [`scripts/check-dco.mjs`](../../scripts/check-dco.mjs), job `DCO` | active |
| 7 | No secret enters the repository. | gitleaks, job `secret scan`, on PRs, `main` and weekly | active |
| 8 | Workflows declare top-level `permissions` and pin every action to a full commit SHA with its version in a comment. | [`scripts/check-workflows.mjs`](../../scripts/check-workflows.mjs) in `verify`; actionlint | active |
| 9 | No real financial data anywhere: code, fixtures, issues, PRs, screenshots. Fixtures and demo data are synthetic. | None can tell real numbers from invented ones. The bug template requires a checkbox; review. | prose |
| 10 | Format and lint are clean. | Biome (`biome ci`) in `verify` | active |
| 11 | TypeScript is strict and type-checks. | `tsc -b` in `verify` | active |
| 12 | Portable packages (`core`, `sdk`, `contracts`, standard plugins) import no Node built-in. | Biome `noRestrictedImports` on their `src/` (`packages/sdk/src/testing` excepted); [`scripts/check-portability.mjs`](../../scripts/check-portability.mjs) in `verify` bundles each entry with its dependencies for a neutral platform and fails on any built-in or unresolved import; `check-plugins.mjs` requires standard plugins to declare `runtimes: ["node", "workerd"]` | active |
| 13 | Migrations are append-only, numbered without gaps, and a shipped migration never changes. | [`scripts/check-migrations.mjs`](../../scripts/check-migrations.mjs) in `verify`, against the merge base with `main`; `runMigrations` in the core refuses a changed or missing applied migration | active |
| 14 | Logic modules have at least 80% line coverage, per file. | Vitest coverage thresholds (`perFile`) in `verify` | active |
| 15 | Each package's `license` field matches its `LICENSE` file; each dependency's licence is compatible with the package it enters (permissive in MIT packages, AGPL-compatible in AGPL ones). | [`scripts/check-licences.mjs`](../../scripts/check-licences.mjs) in `verify`; an unknown or missing licence fails | active |
| 16 | Every plugin manifest is valid. | `tansu plugin validate` ([`packages/cli`](../../packages/cli/src/validate.ts)) on every directory in `plugins/`, through [`scripts/check-plugins.mjs`](../../scripts/check-plugins.mjs) in `verify` | active |
| 17 | Every UI string has an `en` and an `it` entry; plurals use `_one`/`_other`, plus `_many` in Italian. | [`scripts/check-i18n.mjs`](../../scripts/check-i18n.mjs) in `verify`, over the shell's `tansu` namespace and every standard plugin's `locales`: same keys, string values, every CLDR plural form of the language | active |
| 18 | Components use theme tokens only: no hex colours, hand-written radius classes or inline shadows. | [`scripts/check-tokens.mjs`](../../scripts/check-tokens.mjs) in `verify`, over the shell's, `@tansuhq/ui`'s and every standard plugin's `src`: no hex colour or colour function, no radius or shadow class outside the token scale (`rounded-sm`/`-md`/`-lg`, `shadow-sm`…`-xl`), no inline `borderRadius` or `boxShadow` other than `var(...)` | active |
| 19 | A plugin reads and writes only its own tables (`<id>_*`); the core only `_tansu_*`. | [`checkTableOwnership`](../../packages/sdk/src/testing/ownership.ts) over migrations, `tables()`, `sqliteTable()` and `` sql`…` `` in `src/`, run for `plugins/*` by [`scripts/check-plugins.mjs`](../../scripts/check-plugins.mjs) in `verify`; the core's half is review | active (plugins) |
| 20 | Every contract provider passes the contract's conformance suite. | The provider's own tests run the suite from `@tansuhq/contracts/conformance`; [`scripts/check-plugins.mjs`](../../scripts/check-plugins.mjs) in `verify` fails a standard plugin whose tests do not import it and name each contract it provides | active |
| 21 | Money is a safe integer in minor units; monthly series are keyed `YYYY-MM`. | The contracts' zod schemas, validated at every boundary | planned, Phase 1 |
| 22 | The dependency audit passes; every allowlisted advisory has an [accepted-risks.md](accepted-risks.md) entry with a trigger. | audit-ci in CI and weekly on `main`; a test cross-checks the allowlist with this file | planned, Phase 1 |
| 23 | The installer never runs lifecycle scripts and rejects native code. | Install-pipeline tests with fixture packages that carry scripts and `.node` files | planned, M2 |
| 24 | The CSP allows the import map by hash, and the shell's shims re-export every runtime export of the module they wrap. | Tests in `apps/web` and `apps/server` | planned, Phase 1 |
| 25 | Charts follow the wrapper rules: `animation: false`, emphasis disabled on cartesian series, colours as roles, bounded `visualMap` pieces, stable formatter references. | Tests in `@tansuhq/ui` over the option builders | planned, M3 |
| 26 | The FI engine computes nothing while a blocking input is unusable (pension-fund redemption falls back to `false`); both pension-fund payout windows start at `max(work end, first projected month) + 1`; current monthly levels go through the recent-level smoother; observed expense growth is shown, never projected. | Ported tests in `plugins/fi` | planned, M6 |
| 27 | The open top tax band is `upTo: null`, never `Infinity`. | Contract schema for `income-tax@1` and a test in `country-it` | planned, M6 |
| 28 | Price history falls back to the cache when the provider fails, re-fetches a 7-day overlap, fills a null last close from the response metadata, and never uses the provider's `range=` parameter. | Ported tests in `plugins/yahoo-prices` | planned, M5 |
| 29 | Logs never contain amounts, descriptions, merchant or account names. | [`packages/core/src/logger.ts`](../../packages/core/src/logger.ts) redacts by field name at any depth, in `api.logger` and again in the process's log sink; tests in `packages/core/test/logger.test.ts` and `apps/server/test/plugins.test.ts` log a synthetic transaction and scan the output | active |
| 30 | `/mcp` tools are read-only and prefixed with their plugin id. | Registration check in the core | planned, M8 |
| 31 | No change adds a high-severity code-scanning alert. | CodeQL on PRs and `main`; "Require code scanning results" in the ruleset once it has run green on five PRs | planned, M1 |
