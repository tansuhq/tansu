-- What the household owes (docs/contracts/v1.md, liabilities@1).
-- AUTOINCREMENT, so that no id is ever used twice.

CREATE TABLE debts_liabilities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE, -- the name folded by nameKey(): SQLite's NOCASE knows only ASCII
  kind TEXT NOT NULL CHECK (kind IN ('mortgage', 'loan', 'credit', 'other')),
  -- A loan's terms: all of them, or none for a debt without a plan, such as
  -- a credit card.
  principal INTEGER CHECK (principal > 0), -- minor units
  rate REAL CHECK (rate BETWEEN 0 AND 1), -- nominal, a year: 0.03 is 3%
  instalments INTEGER CHECK (instalments BETWEEN 1 AND 600), -- one a month
  first_month TEXT CHECK (first_month GLOB '[12][0-9][0-9][0-9]-[01][0-9]'), -- of the first instalment, YYYY-MM
  version INTEGER NOT NULL DEFAULT 1,
  CHECK (
    (principal IS NULL) = (rate IS NULL)
    AND (principal IS NULL) = (instalments IS NULL)
    AND (principal IS NULL) = (first_month IS NULL)
  )
) STRICT;
