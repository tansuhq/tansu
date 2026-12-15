-- Local accounts and their sessions (ADR 0011, docs/security-model.md).

CREATE TABLE _tansu_users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- The session id never reaches the database: only its SHA-256.
CREATE TABLE _tansu_sessions (
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES _tansu_users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;

CREATE INDEX _tansu_sessions_user_id ON _tansu_sessions (user_id);
