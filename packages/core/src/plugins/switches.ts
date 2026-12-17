import { and, eq } from "drizzle-orm";
import type { Database } from "../database.ts";
import { settings } from "../settings/schema.ts";
import type { LoadedPlugin } from "./loader.ts";

// The admin's switch (issue #120): a disabled plugin stays installed with its
// data, but the next boot skips it before running any of its code. The flag
// is a row of the plugin's own settings, owner = plugin id, key "disabled",
// so a purge removes it with the rest of the plugin.

const DISABLED_KEY = "disabled";

/** The reason the loader records for a plugin an admin disabled. */
export const ADMIN_DISABLED_REASON = "disabled by an admin";

/** The reason the loader records for a third-party plugin in safe mode (docs/plugin-api.md, Safe mode). */
export const SAFE_MODE_REASON = "not loaded in safe mode";

/** The ids of the plugins an admin disabled. */
export async function readDisabledPlugins(db: Database): Promise<Set<string>> {
  const rows = await db.select({ owner: settings.owner }).from(settings).where(eq(settings.key, DISABLED_KEY)).all();
  return new Set(rows.map((row) => row.owner));
}

/** Stores the switch: `disabled` true writes the flag, false removes it. */
export async function writeDisabledPlugin(db: Database, pluginId: string, disabled: boolean, at: Date): Promise<void> {
  if (!disabled) {
    await db.delete(settings).where(and(eq(settings.owner, pluginId), eq(settings.key, DISABLED_KEY)));
    return;
  }
  const value = "true";
  const updatedAt = at.toISOString();
  await db
    .insert(settings)
    .values({ owner: pluginId, key: DISABLED_KEY, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } });
}

/**
 * The ready plugins that would lose a required contract if `pluginId` were
 * disabled: those whose `requires` names a contract that no other ready
 * plugin provides. An admin disables those first.
 */
export function dependentsOf(plugins: readonly LoadedPlugin[], pluginId: string): string[] {
  const ready = plugins.filter((plugin) => plugin.state === "ready" && plugin.pluginId && plugin.manifest);
  const target = ready.find((plugin) => plugin.pluginId === pluginId);
  if (!target) return [];
  const lost = (target.manifest?.provides ?? []).filter(
    (id) => !ready.some((plugin) => plugin !== target && plugin.manifest?.provides?.includes(id)),
  );
  return ready
    .filter((plugin) => plugin !== target && plugin.manifest?.requires?.some((id) => lost.includes(id)))
    .map((plugin) => plugin.pluginId as string);
}
