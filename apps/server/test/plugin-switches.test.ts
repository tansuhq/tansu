import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineContract } from "@tansuhq/contracts";
import {
  ADMIN_DISABLED_REASON,
  createUser,
  type PasswordHasher,
  type Role,
  readDisabledPlugins,
  writeDisabledPlugin,
  writePluginConfig,
} from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type Booted, boot } from "../src/boot.ts";

// The admin's switch (issue #120) end to end: the stored flag, the restart,
// and the next boot skipping the plugin while its data stays.

const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};

const contracts = new Map(
  [
    defineContract({
      id: "tally@1",
      kind: "query",
      cardinality: "single",
      methods: { total: { input: z.object({ month: z.string() }), output: z.number().int() } },
    }),
  ].map((c) => [c.id, c]),
);

const PROVIDER = `export default { setup(api) { api.provide("tally@1", { total: () => 3 }); } };\n`;
const CONSUMER = `export default {
  setup(api) {
    api.routes((app) => {
      app.get("/total", async (c) => c.json({ total: await api.contracts.get("tally@1").total({ month: "2026-01" }) }));
    });
  },
};
`;

function writePlugin(dir: string, id: string, manifest: Record<string, unknown>, entry: string) {
  mkdirSync(dir, { recursive: true });
  const pkg = {
    name: `tansu-plugin-${id}`,
    version: "1.0.0",
    type: "module",
    exports: { ".": "./index.js" },
    engines: { tansu: ">=0.0.0" },
    tansu: { manifest: 1, id, kind: "domain", runtimes: ["node"], ...manifest },
  };
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  writeFileSync(join(dir, "index.js"), entry);
}

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

/** A standard provider, a standard consumer and an installed consumer of the same contract. */
function layout() {
  const base = mkdtempSync(join(tmpdir(), "tansu-switches-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const dataDir = join(base, "data");
  const standardDir = join(base, "standard");
  writePlugin(join(standardDir, "counter"), "counter", { provides: ["tally@1"] }, PROVIDER);
  writePlugin(join(standardDir, "dial"), "dial", { requires: ["tally@1"] }, CONSUMER);
  writePlugin(
    join(dataDir, "plugins", "node_modules", "tansu-plugin-reader"),
    "reader",
    { requires: ["tally@1"] },
    CONSUMER,
  );
  writeFileSync(
    join(dataDir, "plugins", "package.json"),
    JSON.stringify({ dependencies: { "tansu-plugin-reader": "1.0.0" } }),
  );
  const restarts: string[] = [];
  return {
    restarts,
    async boot() {
      for (const server of booted.splice(0)) await server.close();
      const server = await boot({
        dataDir,
        webRoot,
        hasher,
        standardPluginsDir: standardDir,
        log: () => {},
        contracts,
        restart: () => restarts.push("restart"),
      });
      booted.push(server);
      return server;
    },
  };
}

const states = (server: Booted) =>
  Object.fromEntries(server.plugins.map((p) => [p.pluginId, p.state === "ready" ? "ready" : p.reason]));

async function session(server: Booted, role: Role) {
  const username = `${role}-${Math.random().toString(36).slice(2)}`;
  await createUser(server.database.db, hasher, { username, password: "fifteen characters", role });
  const response = await server.app.request("/api/_tansu/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: "fifteen characters" }),
  });
  return { Cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "" };
}

const toggle = (server: Booted, headers: Record<string, string>, action: "disable" | "enable", body: unknown) =>
  server.app.request(`/api/_tansu/plugins/${action}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const errorOf = async (response: Response) => ((await response.json()) as { error: Record<string, unknown> }).error;

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("the admin's plugin switch", () => {
  it("skips a disabled plugin at the next boot, keeps its data, and turns it back on", async () => {
    const env = layout();
    let server = await env.boot();
    expect(states(server)).toEqual({ counter: "ready", dial: "ready", reader: "ready" });
    await writePluginConfig(server.database.db, "reader", { kept: true }, new Date());
    let admin = await session(server, "admin");

    const response = await toggle(server, admin, "disable", { pluginId: "reader" });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ pluginId: "reader", disabled: true, restarting: true });
    await tick();
    expect(env.restarts).toEqual(["restart"]);
    // The same process takes no second change before its restart.
    const busy = await toggle(server, admin, "disable", { pluginId: "dial" });
    expect(busy.status).toBe(409);
    expect((await errorOf(busy)).code).toBe("change_pending");
    // A request that changes nothing answers at once.
    const again = await toggle(server, admin, "disable", { pluginId: "reader" });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ pluginId: "reader", disabled: true, restarting: false });

    server = await env.boot();
    expect(states(server)).toEqual({ counter: "ready", dial: "ready", reader: ADMIN_DISABLED_REASON });
    admin = await session(server, "admin");
    expect((await server.app.request("/api/p/reader/total", { headers: admin })).status).toBe(404);
    const listed = (await (await server.app.request("/api/_tansu/plugins", { headers: admin })).json()) as {
      plugins: { pluginId: string; disabledByAdmin: boolean }[];
    };
    expect(listed.plugins.map((p) => [p.pluginId, p.disabledByAdmin])).toEqual([
      ["counter", false],
      ["dial", false],
      ["reader", true],
    ]);
    // Its settings stay, and it is not a leftover: it is still installed.
    const leftovers = await (await server.app.request("/api/_tansu/plugins/leftovers", { headers: admin })).json();
    expect(leftovers).toEqual({ leftovers: [] });

    const enabled = await toggle(server, admin, "enable", { pluginId: "reader" });
    expect(enabled.status).toBe(202);
    server = await env.boot();
    expect(states(server)).toEqual({ counter: "ready", dial: "ready", reader: "ready" });
    admin = await session(server, "admin");
    expect(await (await server.app.request("/api/p/reader/total", { headers: admin })).json()).toEqual({ total: 3 });
    expect((await toggle(server, admin, "enable", { pluginId: "reader" })).status).toBe(200);
  });

  it("refuses to disable a provider that ready plugins require, until they are disabled", async () => {
    const env = layout();
    let server = await env.boot();
    let admin = await session(server, "admin");
    const refused = await toggle(server, admin, "disable", { pluginId: "counter" });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toEqual({
      code: "required",
      message: "dial, reader cannot work without counter: disable them first",
      dependents: ["dial", "reader"],
    });
    expect(env.restarts).toEqual([]);

    // A standard plugin can be disabled too.
    for (const pluginId of ["dial", "reader", "counter"]) {
      expect((await toggle(server, admin, "disable", { pluginId })).status).toBe(202);
      server = await env.boot();
      admin = await session(server, "admin");
    }
    expect(states(server)).toEqual({
      counter: ADMIN_DISABLED_REASON,
      dial: ADMIN_DISABLED_REASON,
      reader: ADMIN_DISABLED_REASON,
    });
    expect([...(await readDisabledPlugins(server.database.db))].sort()).toEqual(["counter", "dial", "reader"]);
  });

  it("boots when a standard plugin loses a provider an admin disabled", async () => {
    const env = layout();
    let server = await env.boot();
    // As if the flag was stored by an older server that did not check dependents.
    await writeDisabledPlugin(server.database.db, "counter", true, new Date());
    server = await env.boot();
    expect(states(server)).toEqual({
      counter: ADMIN_DISABLED_REASON,
      dial: "requires tally@1, whose provider an admin disabled",
      reader: "requires tally@1, whose provider an admin disabled",
    });
    expect((await server.app.request("/ready")).status).toBe(200);
  });

  it("checks the request and the role", async () => {
    const env = layout();
    const server = await env.boot();
    const admin = await session(server, "admin");
    const invalid = await toggle(server, admin, "disable", { pluginId: "Not An Id" });
    expect(invalid.status).toBe(422);
    expect((await errorOf(invalid)).code).toBe("validation");
    expect((await toggle(server, admin, "enable", null)).status).toBe(422);
    const missing = await toggle(server, admin, "disable", { pluginId: "nowhere" });
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).code).toBe("not_found");
    const editor = await session(server, "editor");
    expect((await toggle(server, editor, "disable", { pluginId: "reader" })).status).toBe(403);
    expect(env.restarts).toEqual([]);
  });
});
