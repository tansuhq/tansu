-- The spreadsheets Tansu copies its data into, each in two tabs of its own
-- (ADR 0008, mirror out). Tansu picks a tab's number before it asks for the
-- tab, so it always knows which ones are its own.

CREATE TABLE google_sheets_mirrors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spreadsheet_id TEXT NOT NULL UNIQUE,
  spreadsheet_title TEXT NOT NULL,
  expenses_tab INTEGER NOT NULL CHECK (expenses_tab >= 0),
  months_tab INTEGER NOT NULL CHECK (months_tab >= 0),
  digest TEXT, -- of what was written last, to write only what changed
  copied_at TEXT, -- the last time the tabs were as Tansu is, ISO 8601, UTC
  report TEXT CHECK (report IS NULL OR json_valid(report)), -- how the last try went
  CHECK (expenses_tab <> months_tab)
) STRICT;
