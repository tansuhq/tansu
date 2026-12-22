-- Expenses that come back every month (rent, subscriptions). The second table
-- holds the months each one has already written: a row the user deleted
-- afterwards does not come back, and a missed month is known.

CREATE TABLE expenses_recurring (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES expenses_categories (id) ON DELETE RESTRICT,
  merchant TEXT,
  description TEXT,
  amount INTEGER NOT NULL, -- minor units
  day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31), -- the month's last day when it is shorter
  first_month TEXT NOT NULL, -- YYYY-MM
  last_month TEXT, -- YYYY-MM, included; NULL while it goes on
  version INTEGER NOT NULL DEFAULT 1,
  CHECK (last_month IS NULL OR last_month >= first_month)
) STRICT;

CREATE INDEX expenses_recurring_category ON expenses_recurring (category_id);

CREATE TABLE expenses_recurring_months (
  recurring_id INTEGER NOT NULL REFERENCES expenses_recurring (id) ON DELETE CASCADE,
  month TEXT NOT NULL, -- YYYY-MM
  PRIMARY KEY (recurring_id, month)
) STRICT, WITHOUT ROWID;
