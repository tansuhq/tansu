import {
  type ApiEnv,
  type Database,
  dependentsOf,
  errorBody,
  type LoadedPlugin,
  readDisabledPlugins,
  requireRole,
  writeDisabledPlugin,
} from "@tansuhq/core";
import { PluginIdSchema } from "@tansuhq/sdk";
import type { Hono } from "hono";
import type { Installer } from "./install.ts";

export type SwitchOptions = {
  db: Database;
  /** What this process loaded. */
  plugins: () => readonly LoadedPlugin[];
  /** Shares the installer's one-change slot, so a switch never restarts the server under a running npm. */
  installer: Pick<Installer, "claim">;
  restart: () => void;
  now?: () => Date;
  log?: (line: string) => void;
};

/**
 * The admin's switch (issue #120). POST /_tansu/plugins/disable and
 * /_tansu/plugins/enable `{ pluginId }` store the flag, answer 202 and
 * restart, like an install: the next boot skips a disabled plugin before
 * any of its code runs, and its data stays. A plugin that ready plugins
 * need for a required contract is refused until they are disabled first.
 * A request that changes nothing answers 200 and does not restart.
 */
export function switchRoutes(api: Hono<ApiEnv>, options: SwitchOptions): void {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => console.error(line));
  for (const disabled of [true, false]) {
    api.post(`/_tansu/plugins/${disabled ? "disable" : "enable"}`, requireRole("admin"), async (c) => {
      const body = (await c.req.json().catch(() => null)) as { pluginId?: unknown } | null;
      const parsed = PluginIdSchema.safeParse(body?.pluginId);
      if (!parsed.success) return c.json(errorBody("validation", "name a plugin id"), 422);
      const pluginId = parsed.data;
      if (!options.plugins().some((plugin) => plugin.pluginId === pluginId))
        return c.json(errorBody("not_found", `no plugin ${pluginId} is installed`), 404);
      if ((await readDisabledPlugins(options.db)).has(pluginId) === disabled)
        return c.json({ pluginId, disabled, restarting: false });
      if (disabled) {
        const dependents = dependentsOf(options.plugins(), pluginId);
        if (dependents.length > 0)
          return c.json(
            {
              error: {
                code: "required",
                message: `${dependents.join(", ")} cannot work without ${pluginId}: disable them first`,
                dependents,
              },
            },
            409,
          );
      }
      const release = options.installer.claim();
      if (!release)
        return c.json(errorBody("change_pending", "another plugin change is running or waits for a restart"), 409);
      try {
        await writeDisabledPlugin(options.db, pluginId, disabled, now());
      } catch (error) {
        release();
        throw error;
      }
      log(
        JSON.stringify({
          level: "info",
          message: disabled ? "plugin disabled by an admin; restarting" : "plugin enabled by an admin; restarting",
          plugin: pluginId,
        }),
      );
      setImmediate(options.restart);
      return c.json({ pluginId, disabled, restarting: true }, 202);
    });
  }
}
