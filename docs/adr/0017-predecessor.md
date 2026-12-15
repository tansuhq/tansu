# 0017. A new codebase; logic ported from kingyo under a scrub rule

- Status: accepted
- Source: founding brief, D17
- Date: 2026-12-15

## Context

kingyo, the maintainer's private dashboard, already solves much of what the standard plugins need: an FI simulator, Italian tax and pension models, investment accounting, a price cache that survives a flaky provider, spreadsheet parsing, a chart layer and a design system. It is also a single-household app built around one spreadsheet, and its repository holds traces of a real person's finances. Tansu is public.

## Decision

- Tansu starts as a new repository with none of kingyo's code or git history.
- Logic is **ported selectively, with its tests**, into the plugin that owns it:

  | kingyo | Tansu |
  |---|---|
  | FI simulation, trajectory, KPIs, pension-fund helpers | `fi` |
  | INPS pension and IRPEF models, and the INPS model write-up | `country-it` |
  | investment accounting | `investments` |
  | the price fetcher and its cache | `yahoo-prices` |
  | Pareto, trend lines, the core aggregations | the matching domain plugins |
  | date parsing, sheet parsing, the raw-sheet readers | `google-sheets`, `csv` |
  | the ECharts wrapper and option builders, the colour roles, the design tokens | `@tansuhq/ui`, the default theme |
  | the FI model write-up, translated to English | `plugins/fi/docs/model.md` |

- **Invariants travel with the port**, each as a test: FI computes nothing while a blocking input is unusable (the pension-fund redemption flag is the deliberate exception and falls back to `false`); both pension-fund payout windows start at `max(work end, first projected month) + 1`; every current monthly level goes through a recent-level smoother, and observed expense growth is shown, never projected; the open top tax band is `upTo: null`, never `Infinity`; prices fall back to cached history, re-fetch a 7-day overlap, fill a null last close from the response metadata and never use `range=`; monthly series are keyed `YYYY-MM`.
- **Scrub rule.** No kingyo document is copied: each is rewritten. No figure, date, parameter, category list or account name that could come from real data enters Tansu. Fixtures are synthetic. When it is unclear whether something is personal, it stays out and the PR's ledger says so.
- **Parity check.** Before the `fi` milestone closes, kingyo's and Tansu's FI engines run on the same synthetic fixture, and a snapshot test proves identical outputs, or a ledger entry explains each intended difference.

## Alternatives rejected

- **Forking kingyo.** Its history contains personal data, its architecture is single-tenant and sheet-backed, and scrubbing a history is harder and less certain than not importing it.
- **Rewriting everything from scratch.** The FI, tax and pension models encode details that took a long time to get right; their tests are the cheapest proof that a port is faithful.

## Consequences

- Porting PRs read kingyo's code and docs but write new prose; reviewers check the scrub rule on every one.
- kingyo is attached to agent sessions read-only. Nothing is ever pushed to it from Tansu work.
- Where kingyo's single-product or single-household assumptions do not fit (one ticker, one sheet), the port generalises them, and the ledger records each change.
