# Roadmap

From foundations to v1.0.0. Each row below is one future issue: one contract or behaviour, verifiable on its own, sized for one PR of under about 400 changed lines of production code ([process](process.md#backlog)). Titles are written as the PR title will be. `human` marks a slice in an area that needs a human merge.

M1's issues (#5 to #32, [milestone M1](https://github.com/tansuhq/tansu/milestone/1)) were created from this page at the end of Phase 0, so the walking skeleton can start; M2's issues (#71 to #100) were created after gate 1, when the maintainer approved this page; M3's issues (#157 to #174, [milestone M3](https://github.com/tansuhq/tansu/milestone/3)) were created, in working order, when the maintainer started it, and so were M4's (#208 to #222, [milestone M4](https://github.com/tansuhq/tansu/milestone/4)) and M5's (#240 to #250, [milestone M5](https://github.com/tansuhq/tansu/milestone/5)); each later milestone's issues are created when the maintainer starts it. Each issue body names its slice id (`M3-04`), so the two stay linked. A slice that turns out larger is split in its issue, not here.

## Gates

| Phase | Ends with |
|---|---|
| **Phase 0: foundations on paper** | Gate 0: the maintainer reviews the ADRs, the specs, this roadmap and the process tooling. |
| **M1: walking skeleton** (Phase 1) | Gate 1: the maintainer runs it with `docker compose up` and approves this roadmap. |
| **M2–M9** | Delivered with auto-merge, except `human` slices. The agent reports at the end of each milestone. |

## M1: Walking skeleton

The core boots in Docker, a toy plugin provides a contract another consumes, the shell shows a sidebar, a widget and a settings form, and a fixture plugin installs at runtime.

| # | Slice | Done when | |
|---|---|---|---|
| M1-01 | `build: set up the npm workspaces with TypeScript, Biome and Vitest` | `verify` runs format, lint, typecheck and tests with coverage thresholds (rules 10, 11, 14) | |
| M1-02 | `ci: add the build job and the licence check` | CI builds every package; `license` fields match `LICENSE` files, and dependency licences fit their package (rule 15); Dependabot tracks npm | |
| M1-03 | `feat(contracts): add money and month primitives` | `Money`, `Month`, `IsoDate`, `roundMinor()` and their zod schemas, with edge cases at 2^53 and rounding ties (rule 21) | |
| M1-04 | `feat(core): validate configuration from the environment` | `TANSU_*` and `*_FILE` variables parsed with zod; a bad value exits naming the variable | |
| M1-05 | `feat(adapter-node): open SQLite through node:sqlite and Drizzle` | WAL and the other PRAGMAs set; `VACUUM INTO` backups; integration test on a temp file | |
| M1-06 | `feat(core): run checksummed SQL migrations` | `_tansu_migrations`; boot refuses an edited migration; CI checks numbering and checksums (rule 13) | |
| M1-07 | `feat(server): serve health, readiness and the SPA` | `/health`, `/ready`, static shell, security headers and CSP with a test | |
| M1-08 | `feat(server): add the supervisor` | spawns the server, waits for `/ready`, restarts with back-off; tested with a fake child | |
| M1-09 | `build(server): add the Docker image and compose file` | multi-stage build on pinned `node:26-alpine`, uid 1000, `/data` volume; CI builds amd64; Dependabot tracks the base image | |
| M1-10 | `feat(core): add users, argon2id hashing and sessions` | admin user, hashing adapter, session cookies per the security model | human |
| M1-11 | `feat(web): add the setup wizard and login` | first boot asks for admin, base currency, locale, number locale, time zone; then login | human |
| M1-12 | `feat(sdk): add definePlugin and the manifest schema` | manifest zod schema; `tansu plugin validate` (rule 16) | |
| M1-13 | `feat(core): load plugins` | discovery, validation, `setup`, disabled-with-reason for third-party failures | |
| M1-14 | `feat(core): resolve contracts and emit contract.changed` | `single`/`multi`, `requires`/`optional`, the event bus | |
| M1-15 | `feat(sdk): add the plugin test harness` | in-memory SQLite with migrations, fixed clock, fake contracts; static table-prefix check (rule 19) | |
| M1-16 | `feat(plugins): add the greeting toy plugins` | `greeting@1` with a conformance suite; a provider and a consumer pass it (rule 20) | |
| M1-17 | `build: enforce the portability gate` | Biome `noRestrictedImports` and a neutral-platform bundle test over core, sdk, contracts and plugins (rule 12) | |
| M1-18 | `feat(core): add the structured logger with redaction` | JSON logs; a synthetic transaction logged through it leaks no amount or description (rule 29) | |
| M1-19 | `feat(web): build the sidebar from plugin nav entries` | direct items and groups, `/p/<id>/<page>` routes, Home and Settings | |
| M1-20 | `feat(web): add i18n with English and Italian` | namespaces per plugin; completeness test (rule 17) | |
| M1-21 | `feat(ui): render kpi and page specs` | spec schemas v1 for `kpi` and `page`; a Home widget from the toy consumer | |
| M1-22 | `feat(web): generate settings forms from config.schema.json` | the toy plugin's form saves and fires `config.changed` | |
| M1-23 | `feat(theme): add the skeleton theme on tokens` | every token from the theming spec; token test over components (rule 18) | |
| M1-24 | `feat(web): load custom pages through the import map` | shims, inline import map, CSP hash; tests for both (rule 24) | |
| M1-25 | `feat(core): install plugins at runtime from a registry` | `--ignore-scripts`, native-code scan, lockfile snapshot, offline rollback (rule 23) | human |
| M1-26 | `test(e2e): add the docker smoke test` | Playwright builds the image, runs the wizard, installs a fixture plugin from Verdaccio, restarts, sees its page, widget and form | |
| M1-27 | `ci: add the dependency audit` | audit-ci on PRs and weekly; the allowlist cross-checked with accepted risks (rule 22) | |
| M1-28 | `ci: add CodeQL analysis` | CodeQL scans JavaScript/TypeScript and the workflows on PRs and `main`, actions pinned by SHA, results confirmed on this SHA-256 repository; once green on five PRs, the maintainer adds "Require code scanning results" to the ruleset (rule 31) | |

## M2: Platform

| # | Slice | Done when | |
|---|---|---|---|
| M2-01 | `feat(web): add the settings sections` | Instance, Users, Plugins, Appearance, Backups | |
| M2-02 | `feat(core): manage users and roles` | invite, change role, disable; role checks on every core route | human |
| M2-03 | `feat(core): add passkeys` | register and sign in with WebAuthn | human |
| M2-04 | `feat(core): add TOTP as a second factor` | enrol, verify, recovery codes | human |
| M2-05 | `feat(core): add the trusted-header mode` | header honoured only from trusted CIDRs, stripped otherwise; settings show the effective configuration | human |
| M2-06 | `feat(core): list the plugin catalog` | npm search by keyword, `verified.json` marks, cached; registry requests work behind an `HTTPS_PROXY` | |
| M2-07 | `feat(web): add the install and upgrade dialog` | on top of the M1 install endpoint: manifest and contract check shown before install; trust statement; progress through restart | human |
| M2-08 | `feat(core): uninstall and purge plugins` | uninstall keeps tables; purge after a backup | human |
| M2-09 | `feat(server): add safe mode` | when the boot after the M1 rollback also fails: third-party plugins off, the culprit and its last log lines shown; `TANSU_SAFE_MODE` | human |
| M2-10 | `feat(core): schedule backups with retention` | scheduled `VACUUM INTO`, list, download, prune | human |
| M2-11 | `feat(core): export and import data` | per-plugin CSV and JSON export hooks, SQLite download, restore from either | human |
| M2-12 | `feat(core): run scheduled jobs` | `api.schedule` cadences in the instance time zone, no overlap, one catch-up run | |
| M2-13 | `feat(core): add the plugin http client` | timeouts, size limits, no cookies, host-only logging | |
| M2-14 | `feat(core): store write-only plugin secrets` | `x-tansu-secret` never returned or logged; an editor saves the settings fields their role sees | human |
| M2-15 | `feat(ui): render chart, table and form specs` | cartesian charts, tables with cursor paging, forms with 409 and 422 handling | |
| M2-16 | `feat(ui): add pie, treemap and sankey charts` | the remaining chart kinds with `identity` colours | |
| M2-17 | `feat(web): arrange the Home grid` | users add, move, resize and remove widgets | |
| M2-18 | `feat(web): reorder and hide sidebar entries` | per user, persisted | |
| M2-19 | `feat(web): switch themes per user` | theme plugins install and switch without reload; charts rebuild | |
| M2-20 | `feat(cli): finish tansu theme check` | fonts (formats, licence file, size), and the same check when a theme plugin installs; tokens, CSS restrictions and contrast landed in M1 | |
| M2-21 | `feat(cli): add create-tansu-plugin and the plugin guide` | template with declarative and custom-page examples (after M2-25); guide in `docs/` | |
| M2-22 | `feat(core): check for updates` | static manifest, nothing sent, `TANSU_UPDATE_CHECK=false` | |
| M2-23 | `feat(web): make the shell a PWA` | precached shell and latin fonts; `/api` never cached | |
| M2-24 | `test(core): evaluate node --permission without addons` | a report and a recommendation in an issue, following ADR 0004 | |
| M2-25 | `feat(web): give custom pages their own stylesheet` | an ADR picks how a custom page's utility classes reach the browser (#59); the greeting page uses a class the shell does not | human |
| M2-26 | `feat(core): revalidate plugin settings after an upgrade` | at boot, stored settings are checked against the plugin's current schema; an invalid field reads as its default and is listed for the admin; nothing is deleted | human |
| M2-27 | `feat(sdk): export requireRole for plugin routes` | the role check `docs/plugin-api.md` documents, portable, with the core's role order; the harness honours it | |
| M2-28 | `test(core): run the SDK harness and the core over the same fixtures` | one fixture plugin goes through `@tansuhq/sdk/testing` and the real loader in a core test, and both agree on registrations, roles and contract checks | |
| M2-29 | `fix(server): answer errors in one shape` | every `/api` error is `{ error: { code, message } }`, the server's own 404, 500 and 503 included (#46) | |
| M2-30 | `build: keep plugins behind the SDK boundary` | a gate in `verify` fails a plugin that imports the core, an adapter, an app or another plugin, in its source or its `package.json` (rule 32, [ADR 0027](adr/0027-plugins-in-the-monorepo.md)) | |

Done on 17 December 2026. Five issues joined the milestone while it ran, each found by a slice above: #105 (an async transaction on `node:sqlite` committed before its callback ended; rule 33), #117 (edit a table row in its form), #120 (disable a plugin without uninstalling it), #129 (the `node --permission` report from M2-24) and #130 (the server runs under `node --permission`, npm moves to the supervisor; [ADR 0029](adr/0029-server-permission-profile.md)).

## M3: Cash flow

| # | Slice | Done when | |
|---|---|---|---|
| M3-01 | `feat(scripts): add the synthetic household generator` | `scripts/demo-data` writes a plausible, invented household for screenshots and e2e; M3-18 loads it | |
| M3-02 | `feat(theme): add the default palette` | wood, iron and one accent, light and dark, nine identity hues; screenshots on demo data; passes `tansu theme check` | human |
| M3-03 | `feat(contracts): add the expense contracts` | `expense-transactions@1`, `monthly-expenses@1`, `expenses.ingest@1` with conformance suites | |
| M3-04 | `feat(expenses): store transactions and categories` | migrations, fixed flag, append-only colour order | |
| M3-05 | `feat(expenses): edit transactions` | routes and forms with `version`; connector rows read-only | |
| M3-06 | `feat(expenses): provide the query contracts` | both pass conformance, dense months with `partial` and `none` | |
| M3-07 | `feat(expenses): accept ingestion` | upsert and snapshot pass conformance | |
| M3-08 | `feat(expenses): seed the month from recurring expenses` | a template creates the month's expected rows | |
| M3-09 | `feat(expenses): add pareto by merchant and category` | ported logic with its tests | |
| M3-10 | `feat(expenses): compare with the same month last year` | KPI and chart with a trend line | |
| M3-11 | `feat(expenses): add the expense pages and widgets` | log, categories, monthly chart, this-month KPI | |
| M3-12 | `feat(contracts): add the income contracts` | `monthly-income@1`, `income.ingest@1` with conformance suites | |
| M3-13 | `feat(income): track monthly income by source` | sources with kinds, entries, provider, ingestion, page | |
| M3-14 | `feat(expenses): show income flowing into categories` | Sankey when `monthly-income@1` is present, degraded message otherwise | |
| M3-15 | `feat(expenses): ship editable starter categories` | a new instance has a generic set, invented for Tansu; the user renames, removes and adds; nothing comes back once removed | |
| M3-16 | `feat(sdk): give plugins transactions` | `api.transaction` commits or rolls back as a whole, in the core and the harness | |
| M3-17 | `feat(web): add page filters` | `month-range` and `select` filters from the declarative spec, kept in the URL | |
| M3-18 | `feat(expenses): export and import expenses` | the plugin's tables round-trip; the demo household loads through the import | |

M3-15 to M3-18 were added when the issues were written: the maintainer asked for the starter categories, and the other three are parts the docs promise and no slice carried. M3-02 comes last, so the palette is judged on the real expense pages.

## M4: Balance sheet

| # | Slice | Done when | |
|---|---|---|---|
| M4-01 | `feat(contracts): add the asset and net-worth contracts` | `asset-balances@1`, `net-worth-series@1`, `asset-balances.ingest@1` with conformance suites | |
| M4-02 | `feat(contracts): add the liability contracts` | `liabilities@1`, `debts.ingest@1` with conformance suites | |
| M4-03 | `feat(net-worth): track accounts and balances` | user-defined accounts and classes, periodic balances | |
| M4-04 | `feat(net-worth): provide asset balances` | dense series with carry-forward | |
| M4-05 | `feat(net-worth): avoid counting an account twice` | the double-counting question decided and implemented | |
| M4-06 | `feat(net-worth): sum net worth across providers` | `net-worth-series@1` from every asset provider minus liabilities | |
| M4-07 | `feat(net-worth): add the net-worth pages and widgets` | trend, allocation by class, KPI | |
| M4-08 | `feat(debts): record loans and their terms` | loans and mortgages with CRUD | |
| M4-09 | `feat(debts): generate amortization schedules` | constant-instalment schedules into the future | |
| M4-10 | `feat(debts): import schedules` | `debts.ingest@1` passes conformance | |
| M4-11 | `feat(debts): provide liabilities and pages` | `liabilities@1` passes conformance; balance chart | |
| M4-12 | `feat(sdk): let a plugin consume a contract it provides` | `net-worth` lists `asset-balances@1` under `provides` and `optional`, and sums its own accounts with everyone else's | |
| M4-13 | `feat(net-worth): accept ingested balances` | `asset-balances.ingest@1` passes conformance | |
| M4-14 | `feat(net-worth): export and import balances` | the plugin's tables round-trip; the demo household has accounts | |
| M4-15 | `feat(debts): export and import loans` | the plugin's tables round-trip; the demo household has a loan | |

M4-12 to M4-15 were added when the issues were written: parts the docs promise and no slice carried. The issues' numbers give the working order.

Done on 23 December 2026. An account that another plugin reports is marked, in `net-worth`, as tracked elsewhere from a month on, which answers the double-counting question of M4-05 ([contracts](contracts/v1.md#asset-balances1)).

## M5: Markets

| # | Slice | Done when | |
|---|---|---|---|
| M5-01 | `feat(core): resolve multi contracts by priority` | admin-ordered providers; first non-null wins per call | |
| M5-02 | `feat(contracts): add the price and investment contracts` | `price-history@1`, `investments.ingest@1` with conformance suites | |
| M5-03 | `feat(yahoo-prices): fetch and cache daily closes` | ported invariants as tests (rule 28) | |
| M5-04 | `feat(yahoo-prices): refresh on a schedule and on demand` | provider passes conformance | |
| M5-05 | `feat(investments): record transactions` | multi-instrument buys, sells, dividends, fees; no symbol in code | |
| M5-06 | `feat(investments): value the portfolio` | latest price, month-end series, `asset-balances@1` with cost basis | |
| M5-07 | `feat(investments): add performance and drawdown` | ported metrics with tests | |
| M5-08 | `feat(investments): add the investment pages and widgets` | holdings, value chart, currency-mismatch warning | |
| M5-09 | `feat(investments): enter prices by hand` | a price on a date for an instrument no price plugin knows | |
| M5-10 | `feat(investments): accept ingestion` | `investments.ingest@1` passes conformance | |
| M5-11 | `feat(investments): export and import investments` | the plugin's tables round-trip; the demo household invests | |

M5-09 to M5-11 were added when the issues were written: parts the docs promise and no slice carried, and prices by hand so that a portfolio has a value without a price plugin. The issues' numbers give the working order.

Done on 23 December 2026. `yahoo-prices` ships switched off, because Yahoo's terms refuse automated collection without permission ([AR-11](architecture/accepted-risks.md#ar-11-yahoo-prices-reads-an-undocumented-endpoint-that-yahoos-terms-do-not-open-to-it)); it was built on fixtures, then tried against Yahoo the same day on four exchanges (Nasdaq, Milan, Xetra, London) and needed no fix.

## M6: Independence

| # | Slice | Done when | |
|---|---|---|---|
| M6-01 | `feat(contracts): add the rule contracts` | the four rule contracts with conformance suites | |
| M6-02 | `feat(country-it): compute income tax` | ported brackets and surtaxes; open top band `null` (rule 27) | |
| M6-03 | `feat(country-it): compute capital-gains tax` | rates by category | |
| M6-04 | `feat(country-it): estimate the state pension` | ported contributory model; its documentation rewritten | |
| M6-05 | `feat(country-it): add pension-fund rules` | severance contribution, early-income and redemption windows, payout tax | |
| M6-06 | `feat(fi): read parameters and wire contracts` | settings, required and optional contracts, degraded states | |
| M6-07 | `feat(fi): simulate month by month` | ported engine and invariants (rule 26) | |
| M6-08 | `feat(fi): compute the trajectory and KPIs` | ported with tests | |
| M6-09 | `feat(fi): add the simulator page` | custom page with live sliders through the import map | |
| M6-10 | `docs(fi): document the model` | the predecessor's model rewritten in English, no real figures | |
| M6-11 | `test(fi): prove parity with the predecessor` | a snapshot on a synthetic fixture matches, or each difference is explained | |
| M6-12 | `feat(web): share the chart with custom pages` | a custom page draws with the shell's ECharts, through the import map | |

M6-12 was added while M6-09 was written: a custom page had no way to draw a chart but to bring its own ECharts.

Done on 23 December 2026. The state-pension estimate covers employees whose first contribution is after 1995, and the rules are those in force in December 2026 ([`country-it`](../plugins/country-it/docs/rules.md)). The model and its simplifications are in [`fi`](../plugins/fi/docs/model.md).

## M7: Connectors

| # | Slice | Done when | |
|---|---|---|---|
| M7-01 | `feat(csv): parse numbers, dates and percentages by locale` | ported parsing with tests | |
| M7-02 | `feat(csv): map long files and import them` | wizard, preview, import once | |
| M7-03 | `feat(csv): map wide files and two header rows` | the wide shapes | |
| M7-04 | `feat(google-sheets): read sheets with a service account` | sheet-client interface, batched reads, backoff | |
| M7-05 | `feat(google-sheets): sync long and wide tabs` | mapping wizard, schedule, sync now, snapshot ingestion | |
| M7-06 | `feat(google-sheets): read month tabs and parameter blocks` | tab per `YYYY-MM`, label/value blocks matched by label | |
| M7-07 | `feat(google-sheets): mirror data out to protected tabs` | raw values, protected ranges, formulas never overwritten | |
| M7-08 | `feat(google-sheets): import a sheet once` | leave the sheet behind | |
| M7-09 | `docs(adr): decide the Apps Script bridge` | spike S5 done; ADR 0025 rewritten with evidence | |
| M7-10 | `feat(google-sheets): connect through the Apps Script bridge` | only if M7-09 accepts it | human |
| M7-11 | `feat(sdk): map a long table to a contract's rows` | the mapping both connectors share | |
| M7-12 | `feat(contracts): hand a connector's rows over to the user` | imported rows become rows entered by hand | |
| M7-13 | `feat(google-sheets): sign in with a service account` | the key signs, and nothing shows it | human |
| M7-14 | `feat(google-sheets): export and import mappings` | the plugin's links round-trip | |

M7-11 to M7-14 were added when the issues were written: a mapping shared by two plugins lives in the SDK, and the sign-in needs a human merge that the reading does not. The issues' numbers give the working order.

Done on 23 December 2026. Neither way in to Google has met the real one: [ADR 0025](adr/0025-google-auth-without-gcp.md) lists what to measure before the first release.

## M8: MCP

| # | Slice | Done when | |
|---|---|---|---|
| M8-01 | `feat(core): issue API tokens` | create, show once, hash, scope, revoke, last used | human |
| M8-02 | `feat(core): serve MCP` | `/mcp` with token auth, prefixed read-only tools (rule 30) | human |
| M8-03 | `feat(expenses): add MCP tools` | expense query, spending structure, current month | |
| M8-04 | `feat(net-worth): add the overview and time-series tools` | overview with optional sections from other plugins | |
| M8-05 | `feat(investments): add the investments tool` | holdings and performance | |
| M8-06 | `feat(fi): add the projection tool` | the same numbers as the page | |
| M8-07 | `feat(core): add the raw-tables tool` | through each plugin's export hook | |
| M8-08 | `feat(sdk): check and run MCP tools` | one set of rules for a tool, in the core and in the harness | |
| M8-09 | `docs: decide how an MCP client signs in` | [ADR 0030](adr/0030-mcp-sign-in.md), then [ADR 0031](adr/0031-mcp-api-tokens-only.md): with an API token, no OAuth | human |
| M8-10 | `feat(core): sign in MCP clients with OAuth` | dropped by ADR 0031 | — |
| M8-11 | `feat(web): list and revoke connected assistants` | dropped by ADR 0031 | — |

M8-08 was added when the issues were written, so that the plugins' tools do not wait for the endpoint, which needs a human merge. M8-09 to M8-11 were added on 23 December 2026, on the maintainer's word, and M8-10 and M8-11 dropped the same day. The issues' numbers give the working order.

Done on 23 December 2026. Claude Code has connected to a scratch instance; claude.ai and its mobile apps have not been tried, because they need an instance on the internet ([connecting an assistant](mcp.md)).

## M9: Release readiness

| # | Slice | Done when | |
|---|---|---|---|
| M9-01 | `docs: write the quick start and operations guide` | `docker run`, compose, every environment variable, backups, upgrades | |
| M9-02 | `feat(server): build the diagnostics bundle` | a command and an admin route; redaction tests | human |
| M9-03 | `docs: add screenshots on demo data` | README and docs | |
| M9-04 | `docs: add the managed-host checklist` | what a host such as PikaPods needs; contacting one is the maintainer's call | |
| M9-05 | `ci: add the multi-arch release workflow` | amd64 and arm64 images, provenance, npm trusted publishing | human |
| M9-06 | `fix(web): pass an accessibility review` | keyboard and screen-reader pass on the shell and standard pages | |
| M9-07 | `feat(server): copy backups to a second folder` | AR-9's trigger handled | human |
| M9-08 | `build: leave the toy plugins out of the image` | the image holds the ten standard plugins only | |
| M9-09 | `feat(web): add the diagnostics button` | an admin reads the bundle and downloads it | |
| M9-10 | `fix(web): use the shell with the keyboard alone` | focus, announcements and text for charts, which an automated check cannot judge | |
| M9-11 | `build: make the npm packages ready to publish` | a plugin made from the template builds against the packed tarballs | |
| M9-12 | `feat(core): ask for a code at setup` | on a public address, only who holds the code becomes the administrator | human |
| M9-13 | `fix(core): count failed logins by visitor behind a proxy` | one visitor's failures no longer block the others | human |
| — | `v1.0.0` tag and first publish | the maintainer says go | ask |

M9-08 to M9-13 were added when the issues were written or while working on them ([milestone M9](https://github.com/tansuhq/tansu/milestone/9)): parts the docs promise and no slice carried. The issues' numbers give the working order. The milestone also carries #342, a first boot that failed once on a data folder that did not exist.

Done on 23 December 2026, except for the tag and the first publish. The release workflow has passed a dry run on GitHub, both architectures included; the jobs that publish have never run. Before the maintainer says go: the steps under "Once" in [releasing](releasing.md#once-before-the-first-release), the text of the plugin licence exception ([#33](https://github.com/tansuhq/tansu/issues/33), [ADR 0026](adr/0026-plugin-licence-exception.md)), and a try of the Google Sheets connector on an invented sheet, since it has only met invented answers.

## After v1

Not planned: the Cloudflare target (Workers + D1, install by commit and rebuild), two-way sync for the long sheet shape, multi-currency, Excel through Microsoft Graph, plugin isolation, bank connectors, more country packs.
