import { describe, expect, it } from "vitest";
import type { Database } from "../src/database.ts";
import { createHostApi, instanceClock, pluginLogger, RegistrationClosedError } from "../src/plugins/host-api.ts";

const instance = { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "en-US", timeZone: "Pacific/Auckland" };

function handle(log: (line: string) => void = () => {}) {
  return createHostApi({
    plugin: { id: "demo", version: "1.2.3" },
    db: {} as Database,
    config: { greeting: "hello" },
    instance,
    now: () => new Date("2026-01-31T12:30:00Z"),
    log,
    signal: new AbortController().signal,
  });
}

describe("createHostApi", () => {
  it("records registrations during setup and refuses them after", () => {
    const { api, registrations, close } = handle();
    const mount = () => {};
    api.routes(mount);
    api.schedule("daily", () => {});
    api.on("config.changed", () => {});
    api.provide("demo-data@1", { read: () => 1 });
    api.ingest("demo.ingest@1", () => ({ inserted: 0, updated: 0, skipped: 0 }));
    api.mcpTool({ name: "q", description: "d", input: {} as never, run: () => null });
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

  it("says which services are not available yet", () => {
    const { api } = handle();
    expect(() => api.contracts.get("x@1")).toThrow(/M1-14/);
    expect(() => api.emit("contract.changed", { contractId: "x@1" })).toThrow(/M1-14/);
    expect(() => api.i18n.t("k")).toThrow(/M1-20/);
    expect(() => api.http.fetch("https://example.org")).toThrow(/not available yet/);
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
