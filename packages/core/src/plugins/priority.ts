import { and, eq, like } from "drizzle-orm";
import type { Hono } from "hono";
import { type ApiEnv, requireRole } from "../auth/http.ts";
import type { Database } from "../database.ts";
import { errorBody } from "../http-errors.ts";
import { settings } from "../settings/schema.ts";
import { CORE_SETTINGS_OWNER } from "../setup.ts";
import type { PluginHost } from "./loader.ts";

// The order in which the providers of a contract with a priority are asked
// (docs/plugin-api.md, Providers in order): one row per contract among the
// core's own settings.

const KEY = "provider-order:";

/** The admin's stored orders, by contract id. */
export async function readProviderOrder(db: Database): Promise<Record<string, string[]>> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, CORE_SETTINGS_OWNER), like(settings.key, `${KEY}%`)))
    .all();
  return Object.fromEntries(rows.map(({ key, value }) => [key.slice(KEY.length), JSON.parse(value) as string[]]));
}

async function writeProviderOrder(db: Database, contractId: string, order: readonly string[], at: Date) {
  const value = JSON.stringify(order);
  const updatedAt = at.toISOString();
  await db
    .insert(settings)
    .values({ owner: CORE_SETTINGS_OWNER, key: `${KEY}${contractId}`, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } });
}

/** GET /_tansu/contracts/priorities and PUT /_tansu/contracts/:id/order, for the admin. */
export function priorityRoutes(
  api: Hono<ApiEnv>,
  {
    db,
    host,
    now = () => new Date(),
  }: { db: Database; host: Pick<PluginHost, "priorities" | "reorder">; now?: () => Date },
): void {
  api.get("/_tansu/contracts/priorities", requireRole("admin"), (c) => c.json({ priorities: host.priorities() }));
  api.put("/_tansu/contracts/:id/order", requireRole("admin"), async (c) => {
    const id = c.req.param("id");
    const current = host.priorities().find(({ contract }) => contract === id);
    if (!current) return c.json(errorBody("not_found", "no contract with a priority and several providers"), 404);
    const body = (await c.req.json().catch(() => null)) as { order?: unknown } | null;
    const order = Array.isArray(body?.order) ? (body.order as unknown[]) : [];
    const whole = order.length === current.providers.length && current.providers.every((p) => order.includes(p));
    if (!whole) return c.json(errorBody("validation", "order lists every provider once"), 422);
    await writeProviderOrder(db, id, order as string[], now());
    host.reorder(id, order as string[]);
    return c.json({ priorities: host.priorities() });
  });
}
