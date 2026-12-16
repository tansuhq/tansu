-- Admins manage users (M2-02): a user can be disabled, and invited by a
-- one-time link. The invite token never reaches the database: only its SHA-256.

ALTER TABLE _tansu_users ADD COLUMN disabled_at TEXT;

CREATE TABLE _tansu_invites (
  token_hash TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
  created_by INTEGER NOT NULL REFERENCES _tansu_users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
) STRICT;
