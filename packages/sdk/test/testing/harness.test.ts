import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineContract } from "@tansuhq/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { definePlugin, type Role } from "../../src/host-api.ts";
import { requireRole } from "../../src/roles.ts";
import { createHarness, TEST_INSTANCE, TEST_NOW } from "../../src/testing/harness.ts";
import tideLog from "./fixtures/tide-log/src/index.ts";

const dir = join(import.meta.dirname, "fixtures", "tide-log");

// Synthetic contracts for the fixture; the real registry is still empty.
const contracts = new Map(
  [
    defineContract({
      id: "tide-tables@1",
      kind: "query",
      cardinality: "single",
      methods: {
        high: {
          input: z.object({ harbour: z.string().min(1), day: z.iso.date() }),
          output: z.object({ heightCm: z.int() }),
        },
      },
    }),
    defineContract({
      id: "tide-log@1",
      kind: "query",
      cardinality: "single",
      methods: { count: { input: z.object({ harbour: z.string() }), output: z.object({ count: z.int().min(0) }) } },
    }),
    defineContract({
      id: "moon-phase@1",
      kind: "query",
      cardinality: "multi",
      methods: { phase: { input: z.object({ day: z.iso.date() }), output: z.object({ phase: z.number() }) } },
    }),
  ].map((contract) => [contract.id, contract] as const),
);

const tides = { "tide-tables@1": { high: ({ harbour }: { harbour: string }) => ({ heightCm: harbour.length * 10 }) } };

describe("createHarness", () => {
  it("applies the plugin's migrations to an in-memory database", async () => {
    const harness = await createHarness({ dir, plugin: tideLog, contracts, providers: tides });
    const objects = harness.sql.all("SELECT name FROM sqlite_schema WHERE name LIKE 'tide_log_%' ORDER BY name");
    expect(objects).toEqual([{ name: "tide_log_entries" }, { name: "tide_log_entries_by_day" }]);
    harness.close();
  });

  it("calls a route as a signed-in user, with fake providers and a fixed clock", async () => {
    const harness = await createHarness({ dir, plugin: tideLog, contracts, providers: tides });
    expect(harness.api.clock.now().toISOString()).toBe(TEST_NOW);
    expect(harness.api.instance).toEqual(TEST_INSTANCE);

    const created = await harness.request("/entries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ harbour: "Northcove" }),
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ heightCm: 90, moon: true });
    expect(harness.sql.all("SELECT harbour, day, height_cm FROM tide_log_entries")).toEqual([
      { harbour: "Northcove", day: TEST_NOW.slice(0, 10), height_cm: 90 },
    ]);
    expect(harness.emitted).toEqual([{ contractId: "tide-log@1", months: [TEST_NOW.slice(0, 7)] }]);

    const listed = await harness.request("/entries");
    expect(((await listed.json()) as { entries: unknown[] }).entries).toHaveLength(1);
    harness.close();
  });

  it("applies the default role rules and lets a test pick the user", async () => {
    const harness = await createHarness({ dir, plugin: tideLog, contracts, providers: tides });
    expect((await harness.request("/entries", { user: null })).status).toBe(401);
    expect((await harness.request("/entries", { method: "POST", user: { id: 2, role: "viewer" } })).status).toBe(403);
    expect(await (await harness.request("/whoami", { user: { id: 7, role: "viewer" } })).json()).toEqual({
      id: 7,
      role: "viewer",
    });
    expect(await (await harness.request("/whoami")).json()).toEqual({ id: 1, role: "admin" });
    expect(() => harness.request("entries")).toThrow(/start with \//);
    harness.close();
  });

  it("moves the clock, and reads today and the month in the instance's time zone", async () => {
    const harness = await createHarness({
      dir,
      plugin: tideLog,
      contracts,
      providers: tides,
      now: "2030-01-31T23:30:00Z",
      instance: { timeZone: "Pacific/Kiritimati" },
    });
    expect(harness.api.clock.today()).toBe("2030-02-01");
    expect(harness.api.clock.month()).toBe("2030-02");
    harness.clock.set("2030-03-10T00:00:00Z");
    expect(harness.api.clock.now().toISOString()).toBe("2030-03-10T00:00:00.000Z");
    harness.clock.advance(60_000);
    expect(harness.api.clock.now().toISOString()).toBe("2030-03-10T00:01:00.000Z");
    harness.close();
  });

  it("exposes the plugin's own provider through a validating client", async () => {
    const harness = await createHarness({ dir, plugin: tideLog, contracts, providers: tides });
    harness.sql.exec("INSERT INTO tide_log_entries (harbour, day, height_cm) VALUES ('Eastmere', '2030-01-01', 40)");
    const client = harness.provided("tide-log@1") as { count(input: unknown): Promise<unknown> };
    expect(await client.count({ harbour: "Eastmere" })).toEqual({ count: 1 });
    await expect(client.count({ harbour: 3 })).rejects.toMatchObject({ code: "invalid_input" });
    expect(() => harness.provided("tide-tables@1")).toThrow(/does not provide/);
    harness.close();
  });

  it("delivers events to the plugin's listeners and runs its jobs", async () => {
    const harness = await createHarness({ dir, plugin: tideLog, contracts, providers: tides });
    await harness.dispatch("contract.changed", { contractId: "tide-tables@1", months: ["2030-01"] });
    expect(((await (await harness.request("/entries")).json()) as { seen: string[] }).seen).toEqual([
      "tide-tables@1:2030-01",
    ]);
    await harness.dispatch("config.changed", { config: { harbour: "Northcove" } });
    expect(harness.api.config).toEqual({ harbour: "Northcove" });
    expect(harness.schedules.map(({ name, cadence }) => ({ name, cadence }))).toEqual([
      { name: "daily-log", cadence: { every: "day", at: "06:00" } },
    ]);
    await harness.runJob("daily-log");
    expect(harness.logs.map((line) => line.message)).toEqual(["config changed", "daily run"]);
    expect(harness.logs[1]).toMatchObject({ level: "info", plugin: "tide-log", at: TEST_NOW });
    await expect(harness.runJob("weekly-log")).rejects.toThrow(/no job weekly-log; it scheduled daily-log/);
    harness.close();
  });

  it("runs an MCP tool, checking what goes in", async () => {
    const harness = await createHarness({ dir, plugin: tideLog, contracts, providers: tides });
    harness.sql.exec("INSERT INTO tide_log_entries (harbour, day, height_cm) VALUES ('Eastmere', '2030-01-01', 40)");
    expect(await harness.runTool("tides", { harbour: "Eastmere" })).toMatchObject({
      ok: true,
      value: { harbour: "Eastmere", tides: 1 },
    });
    expect(await harness.runTool("tides", { harbour: "Nowhere" })).toMatchObject({ code: "refused" });
    expect(await harness.runTool("tides")).toMatchObject({ code: "invalid_input" });
    await expect(harness.runTool("waves")).rejects.toThrow(/no MCP tool waves/);
    harness.close();
  });

  it("tells when a job would next run, from its fixed clock and the instance's time zone", async () => {
    const harness = await createHarness({
      dir,
      plugin: tideLog,
      contracts,
      providers: tides,
      now: "2030-03-30T12:00:00Z",
      instance: { timeZone: "Europe/Rome" },
    });
    // 31 March 2030 is the change to summer time in Rome: 06:00 is 04:00 UTC.
    harness.clock.set("2030-03-30T12:00:00Z");
    expect(harness.nextRun("daily-log").toISOString()).toBe("2030-03-31T04:00:00.000Z");
    harness.clock.advance(86_400_000);
    expect(harness.nextRun("daily-log").toISOString()).toBe("2030-04-01T04:00:00.000Z");
    harness.close();
  });

  it("validates what a fake provider returns, as the core does", async () => {
    const harness = await createHarness({
      dir,
      plugin: tideLog,
      contracts,
      providers: { "tide-tables@1": { high: () => ({ heightCm: 1.5 }) } },
    });
    const response = await harness.request("/entries", { method: "POST", body: JSON.stringify({ harbour: "X" }) });
    expect(response.status).toBe(500);
    harness.close();
  });

  it("serves a multi contract's fake as one provider", async () => {
    let client: unknown;
    const plugin = definePlugin({
      setup(api) {
        api.routes((app) => app.get("/", (c) => c.json({})));
        api.provide("tide-log@1", { count: () => ({ count: 0 }) });
        client = api.contracts;
      },
    });
    const harness = await createHarness({
      dir,
      plugin,
      contracts,
      providers: { ...tides, "moon-phase@1": { phase: () => ({ phase: 0.5 }) } },
    });
    const moon = (client as { get(id: string): { phase(input: unknown): Promise<unknown> } }).get("moon-phase@1");
    expect(await moon.phase({ day: "2030-01-15" })).toEqual([{ provider: "test-provider", result: { phase: 0.5 } }]);
    expect(() => harness.api.contracts.get("unknown@1")).toThrow(/does not declare/);
    harness.close();
  });

  it("answers a multi contract the plugin provides and reads with the plugin itself, then the fake", async () => {
    const root = mkdtempSync(join(tmpdir(), "harness-"));
    const write = (own: string) =>
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({
          name: "tansu-plugin-sums",
          version: "1.0.0",
          type: "module",
          license: "MIT",
          exports: { ".": "./index.js" },
          engines: { tansu: ">=0.0.0" },
          tansu: { manifest: 1, id: "sums", kind: "domain", runtimes: ["node"], provides: [own], optional: [own] },
        }),
      );
    const plugin = definePlugin({
      setup: (api) => api.provide("moon-phase@1", { phase: () => ({ phase: 1 }) }),
    });
    const ask = async (providers = {}) => {
      const harness = await createHarness({ dir: root, plugin, contracts, providers });
      const moon = harness.api.contracts.get("moon-phase@1") as unknown as { phase(i: unknown): Promise<unknown> };
      const answer = await moon.phase({ day: "2030-01-15" });
      harness.close();
      return answer;
    };
    write("moon-phase@1");
    const own = { provider: "sums", result: { phase: 1 } };
    expect(await ask()).toEqual([own]);
    const fake = { "moon-phase@1": { phase: () => ({ phase: 0.5 }) } };
    expect(await ask(fake)).toEqual([own, { provider: "test-provider", result: { phase: 0.5 } }]);

    // With a priority, the first of the two that knows.
    const output = z.object({ phase: z.number() }).nullable();
    const phase = { input: z.object({ day: z.iso.date() }), output };
    const ranked = defineContract({
      ...{ id: "moon-phase@1", kind: "query", cardinality: "multi", priority: true },
      methods: { phase },
    });
    const known = new Map([[ranked.id, ranked]]);
    const first = async (own: object | null) => {
      const plugin = definePlugin({ setup: (api) => api.provide("moon-phase@1", { phase: () => own }) });
      const harness = await createHarness({ dir: root, plugin, contracts: known, providers: fake });
      const client = harness.api.contracts.get("moon-phase@1") as { phase(i: unknown): Promise<unknown> };
      const answer = await client.phase({ day: "2030-01-15" });
      harness.close();
      return answer;
    };
    expect(await first({ phase: 1 })).toEqual(own);
    expect(await first(null)).toEqual({ provider: "test-provider", result: { phase: 0.5 } });
    write("tide-log@1");
    await expect(ask()).rejects.toThrow(/cannot be in both provides and optional/);
  });

  it("refuses what the core would refuse", async () => {
    await expect(createHarness({ dir, plugin: tideLog, contracts })).rejects.toThrow(/tide-tables@1.*fake provider/);
    await expect(createHarness({ dir, plugin: tideLog, providers: tides })).rejects.toThrow(/unknown contract/);
    const lazy = definePlugin({ setup() {} });
    await expect(createHarness({ dir, plugin: lazy, contracts, providers: tides })).rejects.toThrow(
      /declares tide-log@1 in provides but did not register it/,
    );
    const slow = definePlugin({ setup: () => new Promise(() => {}) });
    await expect(createHarness({ dir, plugin: slow, contracts, providers: tides, setupTimeoutMs: 20 })).rejects.toThrow(
      /did not finish within 20 ms/,
    );
    await expect(createHarness({ dir: join(dir, ".."), plugin: tideLog })).rejects.toThrow(/package\.json/);
    const scheduling = (schedule: (api: Parameters<Parameters<typeof definePlugin>[0]["setup"]>[0]) => void) =>
      createHarness({
        dir,
        contracts,
        providers: tides,
        plugin: definePlugin({
          setup(api) {
            api.provide("tide-log@1", { count: () => ({ count: 0 }) });
            schedule(api);
          },
        }),
      });
    await expect(scheduling((api) => api.schedule("Daily", { every: "hour" }, () => {}))).rejects.toThrow(/kebab-case/);
    await expect(
      scheduling((api) => api.schedule("daily", { every: "day", at: "6:00" } as never, () => {})),
    ).rejects.toThrow(/HH:MM/);
    await expect(
      scheduling((api) => {
        api.schedule("tick", { every: "hour" }, () => {});
        api.schedule("tick", { every: "hour", minute: 30 }, () => {});
      }),
    ).rejects.toThrow(/tick is scheduled twice/);
    await expect(scheduling((api) => api.schedule("tick", { every: "hour" }, undefined as never))).rejects.toThrow(
      /no handler/,
    );
    for (const method of ["exportData", "importData"] as const) {
      await expect(scheduling((api) => api[method](undefined as never))).rejects.toThrow(/needs a handler/);
      await expect(
        scheduling((api) => {
          api[method](() => [] as never);
          api[method](() => [] as never);
        }),
      ).rejects.toThrow(/registered twice/);
    }
    const quiet = await scheduling(() => {});
    await expect(quiet.runExport()).rejects.toThrow(/registered no exportData/);
    await expect(quiet.runImport({})).rejects.toThrow(/registered no importData/);
    quiet.close();
  });

  it("closes registration after setup and keeps services that need a later slice off", async () => {
    let saved: Parameters<Parameters<typeof definePlugin>[0]["setup"]>[0] | undefined;
    const plugin = definePlugin({
      setup(api) {
        saved = api;
        api.provide("tide-log@1", { count: () => ({ count: 0 }) });
        expect(() => api.emit("contract.changed", { contractId: "tide-log@1" })).toThrow(/after setup/);
      },
    });
    const harness = await createHarness({ dir, plugin, contracts, providers: tides });
    expect(() => saved?.routes(() => {})).toThrow(/only available during setup/);
    expect(() => harness.api.emit("contract.changed", { contractId: "tide-tables@1" })).toThrow(/provides/);
    expect(() => harness.api.emit("contract.changed", { contractId: "tide-log@1", months: ["2030-1"] })).toThrow(
      /YYYY-MM/,
    );
    await expect(harness.api.http.fetch("https://example.invalid")).rejects.toThrow(/fetch option/);
    expect(harness.api.i18n.t("tide-log:title", { n: 1 })).toBe("tide-log:title");
    expect(harness.api.signal.aborted).toBe(false);
    harness.close();
    expect(harness.api.signal.aborted).toBe(true);
  });

  it("passes a fetch double through to api.http.fetch, under the server's rules", async () => {
    const seen: Request[] = [];
    const fetch = async (request: Request | string | URL) => {
      seen.push(request as Request);
      return new Response("ok", { headers: { "set-cookie": "s=1" } });
    };
    const harness = await createHarness({
      dir,
      plugin: tideLog,
      contracts,
      providers: tides,
      fetch: fetch as typeof globalThis.fetch,
    });
    const response = await harness.api.http.fetch("https://example.invalid/x?q=1", { headers: { cookie: "a=b" } });
    expect(await response.text()).toBe("ok");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(seen[0]?.headers.get("user-agent")).toBe("Tansu");
    expect(seen[0]?.headers.get("cookie")).toBeNull();
    expect(harness.logs.at(-1)).toMatchObject({ message: "http request", host: "example.invalid", status: 200 });
    await expect(
      harness.api.http.fetch("https://example.invalid", { maxBytes: 1 }).then((r) => r.text()),
    ).rejects.toThrow(/larger than 1 bytes/);
    harness.close();
  });

  it("honours requireRole on a route, on top of the default rules", async () => {
    const plugin = definePlugin({
      setup(api) {
        api.provide("tide-log@1", { count: () => ({ count: 0 }) });
        api.routes((app) => {
          app.get("/report", requireRole("editor"), (c) => c.json({ by: c.get("user").id }));
          app.delete("/entries", requireRole("admin"), (c) => c.body(null, 204));
        });
      },
    });
    const harness = await createHarness({ dir, plugin, contracts, providers: tides });
    const as = (role: Role) => ({ user: { id: 4, role } });
    const statuses = await Promise.all(
      (["viewer", "editor", "admin"] as const).map(async (role) => [
        role,
        (await harness.request("/report", as(role))).status,
        (await harness.request("/entries", { method: "DELETE", ...as(role) })).status,
      ]),
    );
    expect(statuses).toEqual([
      ["viewer", 403, 403],
      ["editor", 200, 403],
      ["admin", 200, 204],
    ]);
    harness.close();
  });
});

describe("createHarness and settings", () => {
  it("refuses settings the server would refuse, at creation and on config.changed", async () => {
    await expect(
      createHarness({ dir, plugin: tideLog, contracts, providers: tides, config: { harbour: "", depth: 3 } }),
    ).rejects.toThrow(
      "harness: tide-log settings are not valid: harbour (validation.tooShort), depth (validation.unknown)",
    );
    const harness = await createHarness({
      dir,
      plugin: tideLog,
      contracts,
      providers: tides,
      config: { harbour: "Eastport" },
    });
    expect(harness.api.config).toEqual({ harbour: "Eastport" });
    await expect(harness.dispatch("config.changed", { config: { harbour: 4 } as never })).rejects.toThrow(
      "harbour (validation.type)",
    );
    expect(harness.api.config).toEqual({ harbour: "Eastport" });
    harness.close();
  });

  it("refuses settings for a plugin without a schema, and a schema outside the dialect", async () => {
    const root = mkdtempSync(join(tmpdir(), "tansu-harness-"));
    const write = (name: string, tansu: Record<string, unknown>, files: Record<string, string> = {}) => {
      const at = join(root, name);
      mkdirSync(at);
      const manifest = { manifest: 1, id: name, kind: "domain", runtimes: ["node"], ...tansu };
      writeFileSync(join(at, "package.json"), JSON.stringify({ engines: { tansu: ">=0.0.0" }, tansu: manifest }));
      for (const [file, text] of Object.entries(files)) writeFileSync(join(at, file), text);
      return at;
    };
    const plain = definePlugin({ setup() {} });
    const bare = write("bare", {});
    await expect(createHarness({ dir: bare, plugin: plain, config: { a: 1 } })).rejects.toThrow(
      "harness: bare has settings but declares no configSchema",
    );
    (await createHarness({ dir: bare, plugin: plain, config: {} })).close();
    const odd = write("odd", { configSchema: "c.json" }, { "c.json": JSON.stringify({ type: "string" }) });
    await expect(createHarness({ dir: odd, plugin: plain })).rejects.toThrow(/harness: c\.json: /);
  });

  it("refuses a package without engines.tansu, as the loader does", async () => {
    const root = mkdtempSync(join(tmpdir(), "tansu-harness-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ tansu: { manifest: 1, id: "loose", kind: "domain" } }));
    await expect(createHarness({ dir: root, plugin: definePlugin({ setup() {} }) })).rejects.toThrow(
      "harness: engines.tansu is missing or not a semver range",
    );
  });
});

describe("createHarness with a broken migration", () => {
  it("fails with SQLite's error", async () => {
    const { mkdtempSync, cpSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const copy = join(mkdtempSync(join(tmpdir(), "tansu-harness-")), "tide-log");
    cpSync(dir, copy, { recursive: true });
    writeFileSync(join(copy, "migrations", "0003_broken.sql"), "CREATE TABLE tide_log_entries (id INTEGER);\n");
    await expect(createHarness({ dir: copy, plugin: tideLog, contracts, providers: tides })).rejects.toThrow(
      /already exists/,
    );
  });
});
