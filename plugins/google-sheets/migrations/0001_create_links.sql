-- What the user connected: a tab of a spreadsheet, and how it fills one kind
-- of data. The rows belong to the plugins that took them (ADR 0006); this is
-- sync state only (ADR 0007).

CREATE TABLE google_sheets_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, -- the contracts' source is `google-sheets:<name>`
  name_key TEXT NOT NULL UNIQUE, -- the name folded by nameKey()
  spreadsheet_id TEXT NOT NULL,
  spreadsheet_title TEXT NOT NULL,
  tab_id INTEGER, -- Google's number for the tab, which a new name does not change; NULL for every tab named as a month
  tab_title TEXT NOT NULL,
  mapping TEXT NOT NULL CHECK (json_valid(mapping)), -- MappingSchema of @tansuhq/sdk/tabular
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  synced_at TEXT, -- the last sync that wrote, ISO 8601, UTC
  first_month TEXT, -- the months it wrote, YYYY-MM
  last_month TEXT,
  report TEXT CHECK (report IS NULL OR json_valid(report)), -- how the last try went
  CHECK ((first_month IS NULL) = (last_month IS NULL))
) STRICT;
