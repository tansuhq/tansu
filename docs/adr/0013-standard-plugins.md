# 0013. The ten standard plugins

- Status: accepted
- Source: founding brief, D13
- Date: 2026-12-15

## Context

The core knows nothing about finance, so v1 is useful only through the plugins it ships with. They must cover what the predecessor does for one household, and each must be replaceable by a third-party plugin that serves the same contracts.

## Decision

| Plugin | Kind | Provides | Requires (optional) | Scope |
|---|---|---|---|---|
| `expenses` | domain | expense-transactions, monthly-expenses | (monthly-income) | Transactions with merchant and category; fixed share per category; monthly log seeded from a template of recurring expenses; Pareto by merchant and category; same month vs last year; income → categories Sankey when income is present |
| `income` | domain | monthly-income | — | Monthly income by source |
| `debts` | domain | liabilities | — | Loans and mortgages; amortization schedule generated from loan terms (constant instalment first) or imported; runs into the future |
| `investments` | domain | asset-balances | price-history | Multi-ticker transactions, valuation at the latest price, performance and drawdown metrics, month-end series; no ticker symbol in code |
| `net-worth` | domain | net-worth-series, asset-balances | asset-balances, liabilities | User-defined accounts and asset classes with periodic balances; sums every asset-balances provider, its own included, and subtracts liabilities |
| `fi` | analysis | — | monthly-expenses, monthly-income, net-worth-series, asset-balances, liabilities, the four rule contracts | Month-by-month cashflow simulation (accumulation → gap → pension-fund payout → state pension), FI KPIs and trajectory; a custom page with live sliders |
| `country-it` | country-pack | income-tax, capital-gains-tax, state-pension-estimate, pension-fund-rules | — | IRPEF brackets, capital-gains rates, INPS contributory pension estimate, TFR into the pension fund, RITA and redemption rules |
| `google-sheets` | connector | — | ingestion contracts; query contracts for mirroring | [ADR 0008](0008-spreadsheets.md) |
| `csv` | connector | — | ingestion contracts | Import with the same mapping wizard as Sheets |
| `yahoo-prices` | connector | price-history | — | Daily closes with cached history |

`fi`'s requirements on the rule contracts are optional: without a country pack it simulates without taxes or pensions and says so.

## Alternatives rejected

- **Fewer, larger plugins** (one "personal finance" plugin). It would make the plugin model decorative and leave nothing for a third party to replace.
- **Budgeting, bank sync or multi-currency in v1.** Each is a large feature on its own; bank connectors and multi-currency are v2 topics.

## Consequences

- The standard plugins live in `plugins/<id>`, are AGPL, and are held to the same rules as third-party plugins: they touch only their own tables and run their contracts' conformance suites.
- Each predecessor module ported into one of them carries its tests and invariants ([ADR 0017](0017-predecessor.md)).
