-- Passkeys (M2-03): WebAuthn credentials a user registers to sign in
-- without a password, and the one-time challenges of the ceremonies. A
-- challenge never reaches the database: only its SHA-256.

CREATE TABLE _tansu_passkeys (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES _tansu_users (id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL CHECK (counter >= 0),
  transports TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
) STRICT;

CREATE INDEX _tansu_passkeys_user_id ON _tansu_passkeys (user_id);

CREATE TABLE _tansu_passkey_challenges (
  challenge_hash TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'login')),
  user_id INTEGER REFERENCES _tansu_users (id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;
