-- TOTP as a second factor (M2-04). The secret sits in the database like
-- other secrets (AR-10); it is set when enrolment starts and counts only
-- once totp_enabled_at is set. totp_last_step stops a code being replayed.
-- Recovery codes and the tickets between the password and the code step
-- are stored as SHA-256 hashes.

ALTER TABLE _tansu_users ADD COLUMN totp_secret TEXT;
ALTER TABLE _tansu_users ADD COLUMN totp_enabled_at TEXT;
ALTER TABLE _tansu_users ADD COLUMN totp_last_step INTEGER;

CREATE TABLE _tansu_recovery_codes (
  code_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES _tansu_users (id) ON DELETE CASCADE,
  used_at TEXT
) STRICT;

CREATE INDEX _tansu_recovery_codes_user_id ON _tansu_recovery_codes (user_id);

CREATE TABLE _tansu_login_tickets (
  ticket_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES _tansu_users (id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;
