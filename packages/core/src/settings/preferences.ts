import { and, eq } from "drizzle-orm";
import type { Database } from "../database.ts";
import { settings } from "./schema.ts";

// A user's own preferences (the Home layout, later the sidebar and the
// theme): one JSON value per user and key in _tansu_settings, under owner
// `user:<id>`. The core stores them and knows nothing of their shape; the
// server validates each key before it writes.

/** A preference key: lower-case words joined by hyphens. */
export const PREFERENCE_KEY = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

const owner = (userId: number) => `user:${userId}`;

function checkKey(key: string): void {
  // "config" is a plugin's settings key: readPluginConfigs reads every row that has it.
  if (key.length > 32 || !PREFERENCE_KEY.test(key) || key === "config")
    throw new TypeError(`not a preference key: ${JSON.stringify(key)}`);
}

/** The stored value, or null when the user has never saved this key. */
export async function readPreference(db: Database, userId: number, key: string): Promise<unknown> {
  checkKey(key);
  const row = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, owner(userId)), eq(settings.key, key)))
    .get();
  return row ? (JSON.parse(row.value) as unknown) : null;
}

export async function writePreference(
  db: Database,
  userId: number,
  key: string,
  value: unknown,
  at: Date,
): Promise<void> {
  checkKey(key);
  const json = JSON.stringify(value);
  const updatedAt = at.toISOString();
  await db
    .insert(settings)
    .values({ owner: owner(userId), key, value: json, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value: json, updatedAt } });
}
