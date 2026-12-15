# 0012. International audience, one base currency, country packs

- Status: accepted
- Source: founding brief, D12
- Date: 2026-12-15

## Context

The predecessor is Italian in every assumption: euro amounts, Italian number formats, Italian taxes and pensions. A public project needs contributors and users from other countries, and the parts that differ by country (taxes, pensions) are exactly the parts a newcomer can contribute.

## Decision

- English codebase and docs; the UI ships in English and Italian, and a test enforces both entries for every string.
- **One base currency per instance**, any ISO 4217 code, chosen at setup. No multi-currency in v1.
- **Number formatting locale** is an instance setting, separate from the UI language: an English UI can format `1.234,56`.
- **Country-specific rules** (income tax, capital-gains tax, state pension, pension-fund rules) come from country-pack plugins through rule contracts. `country-it` ships first.

## Alternatives rejected

- **Multi-currency in v1.** Every aggregation would need a conversion at a date, an exchange-rate source and a policy for historical rates: a large surface for a minority of households.
- **Italy only.** It would limit contributors and users to one country and bake one tax system into the analysis code.

## Consequences

- The minor-unit exponent of each currency comes from an ISO 4217 table in `@tansuhq/contracts`, not from `Intl`, whose CLDR digits differ from ISO for a few currencies ([ADR 0019](0019-money-and-time.md)).
- A price in a currency other than the base currency cannot be valued in v1: the investments plugin flags such a holding instead of converting it.
- The `fi` plugin contains no country logic; with no country pack installed, it runs without taxes and pensions and says so.
