-- API tokens (docs/security-model.md, Authentication and sessions): what an
-- AI assistant sends instead of a session. Only the SHA-256 of the token is
-- stored. scope says what a token opens; mcp:read is the only one there is.

CREATE TABLE _tansu_api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES _tansu_users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT, -- null: until it is revoked
  last_used_at TEXT
) STRICT;

CREATE INDEX _tansu_api_tokens_user_id ON _tansu_api_tokens (user_id);
