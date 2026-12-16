-- Synthetic fixture for the SDK's test harness.
CREATE TABLE tide_log_entries (
  id INTEGER PRIMARY KEY,
  harbour TEXT NOT NULL,
  day TEXT NOT NULL,
  height_cm INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
) STRICT;
