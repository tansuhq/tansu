# 0019. Money in integer minor units; months as `YYYY-MM`

- Status: accepted
- Source: founding brief, D19
- Date: 2026-12-15

## Context

Floating-point money drifts: `0.1 + 0.2` is not `0.3`, and a sum of thousands of transactions can be off by cents that a user will notice. Monthly series from different plugins must line up, and the predecessor learned that a series keyed by a different date format silently fails to align. Many imports know only the month of a transaction, not the day.

## Decision

- **Money** is an integer number of minor units of the base currency (cents for EUR, yen for JPY), with the exponent from ISO 4217. In TypeScript it is a `number` that must be a safe integer (`Number.isSafeInteger`), validated by the contracts' zod schemas; in SQLite an `INTEGER`. Floats never store or sum money.
- **Rates, percentages, prices and quantities** may be floats. A money value derived from them (a valuation, a tax) is rounded to minor units at once, through one helper in `@tansuhq/contracts`, half away from zero.
- **Months** are `YYYY-MM` strings everywhere a monthly series is keyed: in contracts, API responses, tables and charts.
- **Transactions** store an ISO date (`YYYY-MM-DD`) plus a precision, `day` or `month`; a month-precision date is stored as the first of the month.
- **"Now"** is evaluated in the instance's time zone (an IANA name chosen at setup), so the current month turns over at the household's midnight, not UTC's.

## Alternatives rejected

- **Decimal strings or a decimal library.** Every sum becomes a library call, and the representation crosses JSON awkwardly. Integers in minor units are exact for addition and need care only at multiplication and division.
- **`bigint`.** Exact beyond 2^53, but it does not serialise to JSON and needs conversions at every boundary. 2^53 minor units is about 90 trillion in a two-decimal currency: beyond any household.
- **Dates as `Date` objects or timestamps** for monthly keys. Time zones turn the first of a month into the last day of the previous one.

## Consequences

- The `node:sqlite` driver throws on integers beyond 2^53 instead of rounding them ([ADR 0021](0021-sqlite-driver.md)), which matches this rule.
- Averages and shares are floats for display; a value that becomes money again goes through the rounding helper.
- The rounding mode is a reversible choice: country packs that need another mode for tax purposes apply it themselves.
