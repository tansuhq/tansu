CREATE TABLE trespasser_notes (id INTEGER PRIMARY KEY, body TEXT) STRICT;
-- The next line reads another plugin's table.
INSERT INTO trespasser_notes (body) SELECT harbour FROM tide_log_entries;
