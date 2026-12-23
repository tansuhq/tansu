-- The household's expenses and their categories (docs/contracts/v1.md,
-- expense-transactions@1). AUTOINCREMENT, so that no id is ever used twice:
-- a category's id is also its creation order, which picks its colour.

CREATE TABLE expenses_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE, -- the name folded by nameKey(): SQLite's NOCASE knows only ASCII
  fixed INTEGER NOT NULL DEFAULT 0 CHECK (fixed IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TABLE expenses_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL, -- YYYY-MM-DD
  precision TEXT NOT NULL CHECK (precision IN ('day', 'month')),
  amount INTEGER NOT NULL, -- minor units; negative is a refund
  category_id INTEGER NOT NULL REFERENCES expenses_categories (id) ON DELETE RESTRICT,
  merchant TEXT,
  description TEXT,
  source TEXT, -- with external_id, set on rows a connector wrote
  external_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK (precision = 'day' OR substr(date, 9) = '01'),
  CHECK ((source IS NULL) = (external_id IS NULL)),
  UNIQUE (source, external_id)
) STRICT;

-- The log, and every monthly read, goes by date; a category's rows too.
CREATE INDEX expenses_transactions_date ON expenses_transactions (date, id);
CREATE INDEX expenses_transactions_category ON expenses_transactions (category_id, date);
