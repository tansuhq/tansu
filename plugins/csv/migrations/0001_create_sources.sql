-- The imports the user named, and how each reads its files. The rows
-- themselves belong to the plugins that took them (ADR 0006); this is sync
-- state only (ADR 0007).

CREATE TABLE csv_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE, -- the name folded by nameKey()
  mapping TEXT NOT NULL CHECK (json_valid(mapping)), -- MappingSchema of @tansuhq/sdk/tabular
  file_name TEXT NOT NULL, -- the last file read
  imported_at TEXT NOT NULL, -- ISO 8601, UTC
  row_count INTEGER NOT NULL DEFAULT 0 -- rows written so far
) STRICT;
