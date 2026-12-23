import { defineContract } from "@tansuhq/contracts";
import type { PluginManifest } from "@tansuhq/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Database } from "../src/database.ts";
import { ContractBroker } from "../src/plugins/contracts.ts";
import { createHostApi, instanceClock, pluginLogger, RegistrationClosedError } from "../src/plugins/host-api.ts";

const instance = {
  baseCurrency: "EUR",
  currencyExponent: 2,
  numberLocale: "en-US",
  timeZone: "Pacific/Auckland",
  language: "en",
};

const contracts = new Map(
  [
    defineContract({
      id: "demo-data@1",
      kind: "query",
      cardinality: "single",
      methods: { read: { input: z.unknown(), output: z.number() } },
    }),
    defineContract({
      id: "demo.ingest@1",
      kind: "ingestion",
      cardinality: "single",
      methods: {
        ingest: { input: z.unknown(), output: z.unknown() },
        release: { input: z.unknown(), output: z.unknown() },
      },
    }),
  ].map((c) => [c.id, c]),
);
const manifest = {
  manifest: 1,
  id: "demo",
  kind: "domain",
  runtimes: ["node"],
  provides: ["demo-data@1", "demo.ingest@1"],
  requires: ["other@1"],
} as PluginManifest;

function handle(
  log: (line: string) => void = () => {},
  broker = new ContractBroker(contracts, log),
  fetch?: typeof globalThis.fetch,
) {
  return createHostApi({
    plugin: { id: "demo", version: "1.2.3" },
    source: "standard",
    manifest,
    broker,
    db: {} as Database,
    config: { greeting: "hello" },
    instance,
    now: () => new Date("2026-01-31T12:30:00Z"),
    log,
    signal: new AbortController().signal,
    ...(fetch ? { fetch } : {}),
  });
}

describe("createHostApi", () => {
  it("records registrations during setup and refuses them after", () => {
    const { api, registrations, close } = handle();
    const mount = () => {};
    api.routes(mount);
    api.schedule("daily", { every: "day", at: "06:00" }, () => {});
    expect(() => api.schedule("daily", { every: "hour" }, () => {})).toThrow(/daily is scheduled twice/);
    expect(() => api.schedule("Bad", { every: "hour" }, () => {})).toThrow(/kebab-case/);
    expect(() => api.schedule("weekly", { every: "week" } as never, () => {})).toThrow(/"hour", "day" or "month"/);
    expect(() => api.schedule("none", { every: "hour" }, null as never)).toThrow(/no handler/);
    const exporter = () => [];
    const importer = () => ({ inserted: 0, updated: 0, skipped: 0 });
    api.exportData(exporter);
    api.importData(importer);
    expect(() => api.exportData(exporter)).toThrow(/exportData is registered twice/);
    expect(() => api.importData(importer)).toThrow(/importData is registered twice/);
    expect(() => api.exportData(null as never)).toThrow(/needs a handler/);
    expect(() => api.importData(null as never)).toThrow(/needs a handler/);
    expect(registrations.exporter).toBe(exporter);
    expect(registrations.importer).toBe(importer);
    api.on("config.changed", () => {});
    api.provide("demo-data@1", { read: () => 1 });
    api.ingest("demo.ingest@1", {
      ingest: () => ({ inserted: 0, updated: 0, unchanged: 0, deleted: 0, rejected: [] }),
      release: () => ({ released: 0, dropped: 0 }),
    });
    expect(() => api.ingest("demo.ingest@1", { ingest: () => 0 } as never)).toThrow(/method release is missing/);
    expect(() => api.provide("demo.ingest@1", { ingest: () => 0 })).toThrow(/use api\.ingest/);
    const tool = { name: "q", description: "d", input: z.strictObject({}), run: () => ({}) };
    api.mcpTool(tool);
    expect(() => api.mcpTool(tool)).toThrow(/q is registered twice/);
    expect(() => api.mcpTool({ ...tool, name: "Q" })).toThrow(/snake_case/);
    expect(registrations.routes).toEqual([mount]);
    expect(registrations.schedules).toHaveLength(1);
    expect(registrations.listeners).toHaveLength(1);
    expect(registrations.providers).toHaveLength(1);
    expect(registrations.ingestors).toHaveLength(1);
    expect(registrations.mcpTools).toHaveLength(1);
    close();
    expect(() => api.routes(mount)).toThrow(RegistrationClosedError);
    expect(() => api.routes(mount)).toThrow("demo: api.routes is only available during setup");
    expect(() => api.on("contract.changed", () => {})).toThrow(RegistrationClosedError);
    expect(registrations.routes).toHaveLength(1);
  });

  it("swaps the config it serves when the host sets a new one, still frozen", () => {
    const h = handle();
    h.setConfig({ greeting: "ciao" });
    expect(h.api.config).toEqual({ greeting: "ciao" });
    expect(Object.isFrozen(h.api.config)).toBe(true);
  });

  it("swaps the instance it serves, and the clock's time zone with it, when setup stores new settings", () => {
    const h = handle();
    h.setInstance({
      ...instance,
      baseCurrency: "JPY",
      currencyExponent: 0,
      timeZone: "America/Los_Angeles",
      language: "en",
    });
    expect(h.api.instance).toEqual({
      ...instance,
      baseCurrency: "JPY",
      currencyExponent: 0,
      timeZone: "America/Los_Angeles",
    });
    expect(Object.isFrozen(h.api.instance)).toBe(true);
    // 12:30 UTC on 31 January is still 31 January in Los Angeles.
    expect(h.api.clock.today()).toBe("2026-01-31");
  });

  it("serves the plugin, a frozen config and instance, and the clock in the instance's zone", () => {
    const { api } = handle();
    expect(api.plugin).toEqual({ id: "demo", version: "1.2.3" });
    expect(api.config).toEqual({ greeting: "hello" });
    expect(Object.isFrozen(api.config)).toBe(true);
    expect(api.instance).toEqual(instance);
    // 12:30 UTC on 31 January is 1 February in Auckland.
    expect(api.clock.today()).toBe("2026-02-01");
    expect(api.clock.month()).toBe("2026-02");
    expect(api.clock.now().toISOString()).toBe("2026-01-31T12:30:00.000Z");
  });

  it("goes through the broker for contracts and events", () => {
    const broker = new ContractBroker(contracts, () => {});
    const { api } = handle(() => {}, broker);
    expect(() => api.contracts.get("x@1")).toThrow(/not in the manifest's requires or optional/);
    expect(() => api.contracts.get("other@1")).toThrow(/resolved after every plugin's setup/);
    expect(() => api.emit("config.changed" as never, { contractId: "demo-data@1" })).toThrow(/only contract.changed/);
    expect(() => api.on("other" as never, () => {})).toThrow(/unknown event/);
    broker.resolve();
    expect(api.contracts.get("other@1")).toBeNull();
    expect(() => api.emit("contract.changed", { contractId: "demo-data@1" })).not.toThrow();
  });

  it("says which services are not available yet", () => {
    const { api } = handle();
    expect(() => api.i18n.t("k")).toThrow(/M1-20/);
  });

  it("sends api.http.fetch through the SDK's client, logged under the plugin", async () => {
    const lines: string[] = [];
    const seen: Request[] = [];
    const fetch = async (request: Request | string | URL) => {
      seen.push(request as Request);
      return new Response("ok");
    };
    const { api } = handle((line) => lines.push(line), undefined, fetch as typeof globalThis.fetch);
    const response = await api.http.fetch("https://example.org/rates?day=1", { headers: { cookie: "a=b" } });
    expect(await response.text()).toBe("ok");
    expect(seen[0]?.headers.get("user-agent")).toBe("Tansu");
    expect(seen[0]?.headers.get("cookie")).toBeNull();
    const line = JSON.parse(lines.at(-1) ?? "{}");
    expect(line).toMatchObject({ plugin: "demo", message: "http request", host: "example.org", status: 200 });
    expect(JSON.stringify(line)).not.toContain("day=1");
  });
});

describe("pluginLogger", () => {
  it("writes JSON lines tagged with the plugin and redacts sensitive field names", () => {
    const lines: string[] = [];
    const logger = handle((line) => lines.push(line)).api.logger;
    logger.info("synced", { rows: 3, amount: 1234, merchantName: "Shop", accountId: "a1" });
    logger.error("failed");
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        level: "info",
        plugin: "demo",
        message: "synced",
        rows: 3,
        amount: "[redacted]",
        merchantName: "[redacted]",
        accountId: "[redacted]",
      },
      { level: "error", plugin: "demo", message: "failed" },
    ]);
    const other: string[] = [];
    const direct = pluginLogger("x", (line) => other.push(line));
    direct.debug("d");
    direct.warn("w", { note: "secret" });
    expect(other.map((line) => JSON.parse(line).level)).toEqual(["debug", "warn"]);
    expect(other[1]).not.toContain("secret");
  });
});

describe("instanceClock", () => {
  it("defaults to the real time", () => {
    expect(instanceClock("UTC").today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
