import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Drizzle mirrors of migrations/0001_users_and_sessions.sql and
// 0004_user_admin.sql; a test in
// adapter-node applies the SQL and compares the two.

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
