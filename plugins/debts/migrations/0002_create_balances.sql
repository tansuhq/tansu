-- What a debt was on record for a month: a connector's schedule, which may
-- run into the future, or a balance entered by hand. It wins over what the
-- terms say (src/schedule.ts).

CREATE TABLE debts_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  liability_id INTEGER NOT NULL REFERENCES debts_liabilities (id) ON DELETE RESTRICT,
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'), -- YYYY-MM
  balance INTEGER NOT NULL CHECK (balance >= 0), -- minor units, owed at month end
  payment INTEGER CHECK (payment >= 0), -- minor units, interest included; NULL when nobody said
  interest INTEGER CHECK (interest >= 0), -- minor units; the interest part of the payment
  connector TEXT, -- with external_id, set on rows a connector wrote
  external_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((connector IS NULL) = (external_id IS NULL)),
  UNIQUE (connector, external_id)
) STRICT;

-- By hand, a debt has one balance a month. Connectors may add their own
-- beside it: which one counts is in src/provide.ts.
CREATE UNIQUE INDEX debts_balances_by_hand ON debts_balances (liability_id, month) WHERE connector IS NULL;
CREATE INDEX debts_balances_liability ON debts_balances (liability_id, month);
CREATE INDEX debts_balances_month ON debts_balances (month, id);
