import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Drizzle mirrors of migrations/0001_users_and_sessions.sql,
// 0004_user_admin.sql, 0005_passkeys.sql, 0006_totp.sql and
// 0008_api_tokens.sql; a test in adapter-node applies the SQL and compares
// the two.

export const ROLES = ["admin", "editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const users = sqliteTable("_tansu_users", {
  id: integer("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ROLES }).notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  /** Set while the account is disabled: it cannot log in and has no session. */
  disabledAt: text("disabled_at"),
  /** The TOTP secret, base32; a second factor only once `totpEnabledAt` is set (M2-04). */
  totpSecret: text("totp_secret"),
  totpEnabledAt: text("totp_enabled_at"),
  /** The last 30-second step a code was accepted for, so none is accepted twice. */
  totpLastStep: integer("totp_last_step"),
});

export const sessions = sqliteTable(
  "_tansu_sessions",
  {
    idHash: text("id_hash").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [index("_tansu_sessions_user_id").on(table.userId)],
);

export const invites = sqliteTable("_tansu_invites", {
  tokenHash: text("token_hash").primaryKey(),
  role: text("role", { enum: ROLES }).notNull(),
  createdBy: integer("created_by")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
});

export const passkeys = sqliteTable(
  "_tansu_passkeys",
  {
    /** The credential id, base64url, as the authenticator chose it. */
    id: text("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The COSE public key, base64url. */
    publicKey: text("public_key").notNull(),
    counter: integer("counter").notNull(),
    /** JSON array of the transports the browser reported. */
    transports: text("transports").notNull(),
    name: text("name").notNull(),
    createdAt: text("created_at").notNull(),
    lastUsedAt: text("last_used_at"),
  },
  (table) => [index("_tansu_passkeys_user_id").on(table.userId)],
);

export const PASSKEY_PURPOSES = ["register", "login"] as const;

export const passkeyChallenges = sqliteTable("_tansu_passkey_challenges", {
  challengeHash: text("challenge_hash").primaryKey(),
  purpose: text("purpose", { enum: PASSKEY_PURPOSES }).notNull(),
  /** The user registering; null for a sign-in, where nobody is known yet. */
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  expiresAt: text("expires_at").notNull(),
});

export const recoveryCodes = sqliteTable(
  "_tansu_recovery_codes",
  {
    codeHash: text("code_hash").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    usedAt: text("used_at"),
  },
  (table) => [index("_tansu_recovery_codes_user_id").on(table.userId)],
);

/** Between a correct password and the TOTP code: who is signing in, for a few minutes. */
export const loginTickets = sqliteTable("_tansu_login_tickets", {
  ticketHash: text("ticket_hash").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: text("expires_at").notNull(),
});

export const apiTokens = sqliteTable(
  "_tansu_api_tokens",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    /** What it opens: `mcp:read` is the only scope there is. */
    scope: text("scope").notNull(),
    createdAt: text("created_at").notNull(),
    /** Null for a token that lasts until it is revoked. */
    expiresAt: text("expires_at"),
    lastUsedAt: text("last_used_at"),
  },
  (table) => [index("_tansu_api_tokens_user_id").on(table.userId)],
);
