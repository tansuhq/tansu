-- What the household receives, by source and month (docs/contracts/v1.md,
-- monthly-income@1). AUTOINCREMENT, so that no id is ever used twice.

CREATE TABLE income_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE, -- the name folded by nameKey(): SQLite's NOCASE knows only ASCII
  kind TEXT NOT NULL CHECK (kind IN ('work', 'pension', 'property', 'investment', 'other')),
  version INTEGER NOT NULL DEFAULT 1
) STRICT;

-- Several entries may share a source and a month: a salary and its bonus.
CREATE TABLE income_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'), -- YYYY-MM
  source_id INTEGER NOT NULL REFERENCES income_sources (id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL, -- minor units, net of tax; negative is a correction
  connector TEXT, -- with external_id, set on rows a connector wrote
  external_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((connector IS NULL) = (external_id IS NULL)),
  UNIQUE (connector, external_id)
) STRICT;

CREATE INDEX income_entries_month ON income_entries (month, id);
CREATE INDEX income_entries_source ON income_entries (source_id, month);
