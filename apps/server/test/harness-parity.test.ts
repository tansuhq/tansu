import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, readMigrations } from "@tansuhq/adapter-node";
import { defineContract } from "@tansuhq/contracts";
import {
  type ApiEnv,
  CORE_MIGRATIONS_OWNER,
  type DiscoveredPlugin,
  type LoadedPlugin,
  loadPlugins,
  runMigrations,
  validateConfig,
} from "@tansuhq/core";
import type { ConfigSchema, Role, RouteUser } from "@tansuhq/sdk";
import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { coreMigrationsDir, coreVersion, PROVISIONAL_INSTANCE } from "../src/boot.ts";
import parity from "./fixtures/parity/src/index.ts";
import paritySource, { parts, source } from "./fixtures/parity-source/src/index.ts";

// M2-28: one fixture plugin through @tansuhq/sdk/testing and through the
// real loader, so the harness a plugin author trusts cannot drift from the
// host that runs the plugin. Each check states what both must agree on and
// fails with both sides when they do not.

const fixtures = join(import.meta.dirname, "fixtures");
const dir = join(fixtures, "parity");

// Synthetic contracts for the fixture.
const contracts = new Map(
  [
    defineContract({
      id: "parity-source@1",
      kind: "query",
      cardinality: "single",
      methods: { read: { input: z.object({ key: z.string().min(1) }), output: z.object({ value: z.int() }) } },
    }),
    defineContract({
      id: "parity-count@1",
      kind: "query",
      cardinality: "single",
      methods: { count: { input: z.object({ month: z.string() }), output: z.object({ total: z.int() }) } },
    }),
    defineContract({
      id: "parity-parts@1",
      kind: "query",
      cardinality: "multi",
      methods: { parts: { input: z.object({ of: z.string() }), output: z.array(z.string()) } },
    }),
  ].map((contract) => [contract.id, contract] as const),
);

function discovered(name: string, entry: unknown): DiscoveredPlugin {
  const location = join(fixtures, name);
  return {
    source: "standard",
    location,
    packageJson: JSON.parse(readFileSync(join(location, "package.json"), "utf8")),
    packageError: null,
    readMigrations: () => [],
    importEntry: async () => ({ default: entry }),
  };
}

const closing: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** The fixture as the real loader runs it, with the source as a real plugin. */
async function real(): Promise<{ plugin: LoadedPlugin; request: (path: string, init: Init) => Promise<Response> }> {
  const data = mkdtempSync(join(tmpdir(), "tansu-parity-"));
  const adapter = openDatabase(join(data, "tansu.sqlite"));
  closing.push(() => adapter.close());
  await runMigrations(adapter, [{ owner: CORE_MIGRATIONS_OWNER, migrations: readMigrations(coreMigrationsDir()) }], {
    backupDir: join(data, "backups"),
  });
  const host = await loadPlugins({
    adapter,
    discovered: [discovered("parity-source", paritySource), discovered("parity", parity)],
    coreVersion: coreVersion(),
    runtime: "node",
    instance: PROVISIONAL_INSTANCE,
    backupDir: join(data, "backups"),
    contracts,
    log: () => {},
  });
  closing.push(() => host.stop());
  const plugin = host.plugins.find((p) => p.pluginId === "parity");
  if (plugin?.state !== "ready") throw new Error(`parity did not load: ${plugin?.reason}`);
  return {
    plugin,
    request: (path, { user, ...init }) => {
      const api = new Hono<ApiEnv>();
      api.use(async (c, next) => {
        if (user) c.set("user", { ...user, username: "u" } as unknown as ApiEnv["Variables"]["user"]);
        await next();
      });
      host.mountRoutes(api);
      return Promise.resolve(api.request(`/p/parity${path}`, init));
    },
  };
}

type Init = RequestInit & { user: RouteUser | null };

async function harness(config: Record<string, unknown> = { target: 1 }): Promise<Harness> {
  const providers = { "parity-source@1": source, "parity-parts@1": parts };
  const h = await createHarness({ dir, plugin: parity, contracts, providers, config });
  closing.push(() => h.close());
  return h;
}

describe("the SDK harness and the real loader", () => {
  it("agree on what the plugin registered", async () => {
    const { plugin } = await real();
    const h = await harness();
    const loader = plugin.registrations;
    expect({
      provides: h.manifest.provides?.filter((id) => h.provided(id) !== undefined),
      schedules: h.schedules.map(({ name, cadence }) => ({ name, cadence })),
      mcpTools: h.mcpTools.map((tool) => tool.name),
    }).toEqual({
      provides: loader?.providers.map((p) => p.contractId),
      schedules: loader?.schedules.map(({ name, cadence }) => ({ name, cadence })),
      mcpTools: loader?.mcpTools.map((tool) => tool.name),
    });
  });

  it("agree on what a transaction keeps", async () => {
    const { request } = await real();
    const h = await harness();
    const user: RouteUser = { id: 4, role: "viewer" };
    const kept = { outcomes: ["a", "half way", "b", "nested_transaction"], rows: ["a1", "a2", "b1", "b2"] };
    const [loader, sdk] = await Promise.all([
      request("/transactions", { user }).then((response) => response.json()),
      h.request("/transactions", { user }).then((response) => response.json()),
    ]);
    expect({ loader, sdk }).toEqual({ loader: kept, sdk: kept });
  });

  it("agree on who may call each route", async () => {
    const { request } = await real();
    const h = await harness();
    const routes = [
      ["GET", "/read"],
      ["POST", "/write"],
      ["GET", "/report"],
      ["DELETE", "/all"],
      ["GET", "/missing"],
    ] as const;
    const users: (RouteUser | null)[] = [
      null,
      ...(["viewer", "editor", "admin"] as Role[]).map((role) => ({ id: 4, role })),
    ];
    const table = async (call: (path: string, init: Init) => Promise<Response>) => {
      const rows: string[] = [];
      for (const [method, path] of routes)
        for (const user of users)
          rows.push(`${method} ${path} as ${user?.role ?? "nobody"}: ${(await call(path, { method, user })).status}`);
      return rows;
    };
    expect(await table((path, { user, ...init }) => h.request(path, { ...init, user }))).toEqual(await table(request));
  });

  it("agree on contract checks, in both directions", async () => {
    const { request } = await real();
    const h = await harness();
    const answers = async (call: (path: string, init: Init) => Promise<Response>) => {
      const out: Record<string, unknown> = {};
      for (const key of ["abc", "number", "broken", "throws"]) {
        const response = await call(`/source?key=${key}`, { user: { id: 4, role: "viewer" } });
        out[key] = [response.status, await response.json()];
      }
      return out;
    };
    const fromHarness = await answers((path, { user, ...init }) => h.request(path, { ...init, user }));
    expect(fromHarness).toEqual(await answers(request));
    expect(fromHarness.abc).toEqual([200, { value: 3 }]);
  });

  it("agree on a contract the plugin both provides and reads", async () => {
    const { request } = await real();
    const h = await harness();
    const user: RouteUser = { id: 4, role: "viewer" };
    const [loader, sdk] = await Promise.all([
      request("/parts", { user }).then((response) => response.json()),
      h.request("/parts", { user }).then((response) => response.json()),
    ]);
    const every = [["own x"], ["source x"]];
    expect({ loader, sdk }).toEqual({ loader: every, sdk: every });
  });

  it("agree on which settings are valid", async () => {
    const schema = JSON.parse(readFileSync(join(dir, "config.schema.json"), "utf8")) as ConfigSchema;
    const cases: Record<string, unknown>[] = [
      { target: 1 },
      { target: 2, start: "2030-01", mode: "fast" },
      {},
      { target: -1 },
      { target: 1, start: "2030-13" },
      { target: 1, mode: "medium", extra: true },
    ];
    for (const config of cases) {
      const fields = Object.keys(validateConfig(schema, config)).sort();
      const outcome = await harness(config).then(
        () => [],
        (error: Error) => [...(error.message.match(/[a-z.]+(?= \()/g) ?? [])].sort(),
      );
      expect({ config, harness: outcome }).toEqual({ config, harness: fields });
    }
  });
});
