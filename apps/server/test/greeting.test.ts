import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, readMigrations } from "@tansuhq/adapter-node";
import {
  type ApiEnv,
  CORE_MIGRATIONS_OWNER,
  type DiscoveredPlugin,
  hasRole,
  loadPlugins,
  PluginLoadError,
  type Role,
  runMigrations,
} from "@tansuhq/core";
import { ROLES, hasRole as sdkHasRole } from "@tansuhq/sdk";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { coreMigrationsDir, coreVersion, PROVISIONAL_INSTANCE } from "../src/boot.ts";

// The toy plugins of plugins/ through the real loader and the real contract
// registry (M1-16). Their entries are imported by package name, which the
// tests resolve to source: verify runs without a build, and the adapter's
// discovery imports the built dist/.

const root = join(import.meta.dirname, "..", "..", "..", "plugins");
const entries: Record<string, () => Promise<Record<string, unknown>>> = {
  "greeting-provider": () => import("@tansuhq/plugin-greeting-provider"),
  "greeting-consumer": () => import("@tansuhq/plugin-greeting-consumer"),
};

function toy(name: string, source: DiscoveredPlugin["source"]): DiscoveredPlugin {
  const location = join(root, name);
  return {
    source,
    location,
    packageJson: JSON.parse(readFileSync(join(location, "package.json"), "utf8")),
    packageError: null,
    readMigrations: () => [],
    importEntry: entries[name] as () => Promise<Record<string, unknown>>,
  };
}

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

async function load(discovered: DiscoveredPlugin[]) {
  const dir = mkdtempSync(join(tmpdir(), "tansu-greeting-"));
  const adapter = openDatabase(join(dir, "tansu.sqlite"));
  closing.push(() => adapter.close());
  await runMigrations(adapter, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrationsDir()) }], {
    backupDir: join(dir, "backups"),
  });
  const host = await loadPlugins({
    adapter,
    discovered,
    coreVersion: coreVersion(),
    runtime: "node",
    instance: PROVISIONAL_INSTANCE,
    backupDir: join(dir, "backups"),
    log: () => {},
  });
  closing.push(async () => host.stop());
  return host;
}

describe("the greeting toy plugins", () => {
  it("load together, and the consumer's route answers through the provider", async () => {
    const host = await load([toy("greeting-provider", "standard"), toy("greeting-consumer", "standard")]);
    expect(host.plugins.map((p) => [p.pluginId, p.state])).toEqual([
      ["greeting-provider", "ready"],
      ["greeting-consumer", "ready"],
    ]);
    const api = new Hono<ApiEnv>();
    api.use(async (c, next) => {
      c.set("user", { id: 1, name: "viewer", role: "viewer" } as unknown as ApiEnv["Variables"]["user"]);
      await next();
    });
    host.mountRoutes(api);
    const response = await api.request("/p/greeting-consumer/message?name=Ada");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "Hello, Ada!" });
  });

  it("honour the SDK's requireRole behind the core's default rules", async () => {
    const host = await load([toy("greeting-provider", "standard"), toy("greeting-consumer", "standard")]);
    const statuses: [Role, number, number][] = [];
    for (const role of ["viewer", "editor", "admin"] as const) {
      const api = new Hono<ApiEnv>();
      api.use(async (c, next) => {
        c.set("user", { id: 2, name: role, role } as unknown as ApiEnv["Variables"]["user"]);
        await next();
      });
      host.mountRoutes(api);
      statuses.push([
        role,
        (await api.request("/p/greeting-consumer/names/renames")).status,
        (await api.request("/p/greeting-consumer/names", { method: "DELETE" })).status,
      ]);
    }
    expect(statuses).toEqual([
      ["viewer", 403, 403],
      ["editor", 200, 403],
      ["admin", 200, 204],
    ]);
  });

  it("share one role order between the SDK and the core", () => {
    for (const role of ROLES) for (const needed of ROLES) expect(sdkHasRole(role, needed)).toBe(hasRole(role, needed));
  });

  it("disable an installed consumer without a provider, naming the contract", async () => {
    const host = await load([toy("greeting-consumer", "installed")]);
    expect(host.plugins.map((p) => [p.pluginId, p.state, p.reason])).toEqual([
      ["greeting-consumer", "disabled", "requires greeting@1, which no ready plugin provides"],
    ]);
  });

  it("fail the boot for a standard consumer without a provider", async () => {
    await expect(load([toy("greeting-consumer", "standard")])).rejects.toThrow(PluginLoadError);
    await expect(load([toy("greeting-consumer", "standard")])).rejects.toThrow(/requires greeting@1/);
  });
});
