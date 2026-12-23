-- What the household owns: accounts and their balances at month end
-- (docs/contracts/v1.md, asset-balances@1). AUTOINCREMENT, so that no id is
-- ever used twice.

CREATE TABLE net_worth_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE, -- the name folded by nameKey(): SQLite's NOCASE knows only ASCII
  class TEXT NOT NULL CHECK (class IN ('cash', 'investments', 'pension', 'property', 'vehicle', 'other')),
  liquid INTEGER NOT NULL CHECK (liquid IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1
) STRICT;

-- A month without a row carries the last balance forward; a closed account
-- has a row with zero.
CREATE TABLE net_worth_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES net_worth_accounts (id) ON DELETE RESTRICT,
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'), -- YYYY-MM
  balance INTEGER NOT NULL CHECK (balance >= 0), -- minor units, at month end
  cost_basis INTEGER CHECK (cost_basis >= 0), -- minor units; what was paid in, when known
  connector TEXT, -- with external_id, set on rows a connector wrote
  external_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((connector IS NULL) = (external_id IS NULL)),
  UNIQUE (connector, external_id)
) STRICT;

-- By hand, an account has one balance a month. Connectors may add their own
-- beside it: which one counts is in src/series.ts.
CREATE UNIQUE INDEX net_worth_balances_by_hand ON net_worth_balances (account_id, month) WHERE connector IS NULL;
CREATE INDEX net_worth_balances_account ON net_worth_balances (account_id, month);
CREATE INDEX net_worth_balances_month ON net_worth_balances (month, id);
