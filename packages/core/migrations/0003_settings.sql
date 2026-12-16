-- Settings (docs/plugin-api.md, Configuration): one JSON value per owner
-- and key. A plugin's settings are owner = its id, key = 'config'; the
-- instance's own settings will use owner 'tansu'.

CREATE TABLE _tansu_settings (
  owner TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL CHECK (json_valid(value)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner, key)
) STRICT;
