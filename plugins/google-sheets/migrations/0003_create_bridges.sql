-- The spreadsheets Tansu reads through a script the user put in them (ADR
-- 0025). The secrets are stored as a plugin's secret settings are (AR-10),
-- and no route answers with one.

CREATE TABLE google_sheets_bridges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spreadsheet_id TEXT NOT NULL UNIQUE,
  spreadsheet_title TEXT, -- known once the script answers
  url TEXT, -- where the script answers
  secret TEXT, -- the one it answers to
  next_secret TEXT, -- of a script the user was given and has not published yet
  CHECK ((url IS NULL) = (secret IS NULL)),
  CHECK (secret IS NOT NULL OR next_secret IS NOT NULL)
) STRICT;
