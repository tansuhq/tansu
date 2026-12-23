import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { type ApiEnv, createUser, type LoadedPlugin, type PasswordHasher } from "@tansuhq/core";
import type { ExportHandler, ImportHandler, PluginExport } from "@tansuhq/sdk";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";
import { dataExportRoutes, exportEntries, zip } from "../src/data-export.ts";

// The instance's data export and a plugin's import (M2-11).

/** Reads a zip back through its central directory, checking every entry's CRC. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const buffer = Buffer.from(bytes);
  const end = buffer.length - 22;
  expect(buffer.readUInt32LE(end)).toBe(0x06054b50);
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const files = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(buffer.readUInt32LE(at)).toBe(0x02014b50);
    expect(buffer.readUInt16LE(at + 8) & 0x0800).toBe(0x0800);
    const crc = buffer.readUInt32LE(at + 16);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const offset = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    expect(buffer.readUInt32LE(offset)).toBe(0x04034b50);
    const start = offset + 30 + buffer.readUInt16LE(offset + 26);
    const data = inflateRawSync(buffer.subarray(start, start + size));
    expect(crc32(data), name).toBe(crc);
    files.set(name, data.toString("utf8"));
    at += 46 + nameLength;
  }
  return files;
}

describe("zip", () => {
  it("writes entries a reader finds through the central directory", () => {
    const files = unzip(
      zip(
        [
          { name: "a.txt", data: new TextEncoder().encode("hello ".repeat(100)) },
          { name: "dir/è.json", data: new TextEncoder().encode("{}") },
          { name: "empty", data: new Uint8Array() },
        ],
        new Date("2026-06-01T10:20:30.000Z"),
      ),
    );
    expect([...files.keys()]).toEqual(["a.txt", "dir/è.json", "empty"]);
    expect(files.get("a.txt")).toBe("hello ".repeat(100));
    expect(files.get("empty")).toBe("");
    expect(unzip(zip([], new Date())).size).toBe(0);
  });

  it("lays a plugin's export out as its tables and one JSON file", () => {
    const data: PluginExport = {
      format: "tansu-plugin-export",
      version: 1,
      plugin: "goals",
      pluginVersion: "1.0.0",
      exportedAt: "2026-06-01T00:00:00.000Z",
      tables: [
        { name: "goals", format: "csv", rows: [{ id: 1, title: "Bike" }] },
        { name: "rules", format: "json", data: { a: 1 } },
      ],
    };
    const entries = exportEntries(data);
    expect(entries.map((entry) => entry.name)).toEqual(["goals/goals.csv", "goals/rules.json", "goals.json"]);
    expect(new TextDecoder().decode(entries[0]?.data)).toBe("id,title\r\n1,Bike\r\n");
    expect(JSON.parse(new TextDecoder().decode(entries[2]?.data))).toEqual(data);
  });
});

const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};

describe("the export and import routes on the toy plugins", () => {
  let server: Booted | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function start() {
    const base = mkdtempSync(join(tmpdir(), "tansu-export-"));
    const webRoot = join(base, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
    const dataDir = join(base, "data");
    const standardPluginsDir = join(import.meta.dirname, "..", "..", "..", "plugins");
    server = await boot({ dataDir, webRoot, hasher, standardPluginsDir, log: () => {} });
    const booted = server;
    const signIn = async (role: "admin" | "editor") => {
      await createUser(booted.database.db, hasher, { username: role, password: "fifteen characters", role });
      const login = await booted.app.request("/api/_tansu/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: role, password: "fifteen characters" }),
      });
      return { Cookie: login.headers.get("Set-Cookie")?.split(";")[0] ?? "", "Content-Type": "application/json" };
    };
    return { server: booted, dataDir, signIn };
  }

  it("exports every plugin's tables and imports one plugin's file after a backup", async () => {
    const { server, dataDir, signIn } = await start();
    const admin = await signIn("admin");
    const response = await server.app.request("/api/_tansu/export", { headers: admin });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="tansu-export-\d{8}T\d{6}Z\.zip"$/,
    );
    const files = unzip(new Uint8Array(await response.arrayBuffer()));
    expect([...files.keys()].sort()).toEqual([
      "csv.json",
      "csv/imports.json",
      "debts.json",
      "debts/balances.csv",
      "debts/liabilities.csv",
      "expenses.json",
      "expenses/categories.csv",
      "expenses/recurring.csv",
      "expenses/transactions.csv",
      "google-sheets.json",
      "google-sheets/links.json",
      "greeting-consumer.json",
      "greeting-consumer/names.csv",
      "greeting-consumer/stats.json",
      "income.json",
      "income/entries.csv",
      "income/sources.csv",
      "investments.json",
      "investments/instruments.csv",
      "investments/prices.csv",
      "investments/transactions.csv",
      "net-worth.json",
      "net-worth/accounts.csv",
      "net-worth/balances.csv",
    ]);
    expect(files.get("greeting-consumer/names.csv")?.split("\r\n")[0]).toBe("id,name,version");

    const file = JSON.parse(files.get("greeting-consumer.json") ?? "{}") as PluginExport;
    const changed = { ...file, tables: [{ name: "names", format: "csv", rows: [{ name: "Hedy" }, { name: "Ada" }] }] };
    const backups = () => readdirSync(join(dataDir, "backups")).length;
    const before = backups();
    const imported = await server.app.request("/api/_tansu/import", {
      method: "POST",
      headers: admin,
      body: JSON.stringify(changed),
    });
    expect(imported.status).toBe(200);
    expect(await imported.json()).toMatchObject({
      plugin: "greeting-consumer",
      result: { inserted: 1, updated: 0, skipped: 1 },
      backup: expect.stringMatching(/^tansu-change-/),
    });
    expect(backups()).toBe(before + 1);
    const again = unzip(
      new Uint8Array(await (await server.app.request("/api/_tansu/export", { headers: admin })).arrayBuffer()),
    );
    expect(again.get("greeting-consumer/names.csv")).toContain(",Hedy,1\r\n");
  });

  it("refuses a file that is not an export, a plugin without an import, and anyone but the admin", async () => {
    const { server, signIn } = await start();
    const admin = await signIn("admin");
    const post = (body: string, headers = admin) =>
      server.app.request("/api/_tansu/import", { method: "POST", headers, body });
    const bad = await post("not json");
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ error: { code: "validation", fields: { format: "invalid" } } });
    const file = {
      format: "tansu-plugin-export",
      version: 1,
      plugin: "greeting-provider",
      pluginVersion: "0.0.0",
      exportedAt: "2026-06-01T00:00:00.000Z",
      tables: [],
    };
    expect((await post(JSON.stringify(file))).status).toBe(404);
    expect((await post(JSON.stringify({ ...file, plugin: "nobody" }))).status).toBe(404);
    const editor = await signIn("editor");
    expect((await server.app.request("/api/_tansu/export", { headers: editor })).status).toBe(403);
    expect((await post(JSON.stringify(file), editor)).status).toBe(403);
  });
});

describe("the export and import routes when a plugin fails", () => {
  const plugin = (id: string, registrations: { exporter?: ExportHandler; importer?: ImportHandler }) =>
    ({
      packageName: id,
      pluginId: id,
      version: "1.0.0",
      source: "installed",
      state: "ready",
      reason: null,
      manifest: null,
      registrations: { exporter: registrations.exporter ?? null, importer: registrations.importer ?? null },
    }) as unknown as LoadedPlugin;

  function app(
    plugins: LoadedPlugin[],
    backup: () => Promise<string> = async () => "/data/backups/tansu-change-x.sqlite",
  ) {
    const lines: string[] = [];
    const api = new Hono<ApiEnv>();
    api.use((c, next) => {
      c.set("user", { id: 1, username: "admin", role: "admin" } as never);
      return next();
    });
    dataExportRoutes(api, { plugins: () => plugins, backup, log: (line) => lines.push(line), timeoutMs: 20 });
    return { api, lines };
  }
  const file = (id: string) => ({
    format: "tansu-plugin-export",
    version: 1,
    plugin: id,
    pluginVersion: "1.0.0",
    exportedAt: "2026-06-01T00:00:00.000Z",
    tables: [],
  });
  const post = (api: Hono<ApiEnv>, id: string) =>
    api.request("/_tansu/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(file(id)),
    });

  it("lists a plugin whose export throws or hangs in errors.json, and keeps the others", async () => {
    const { api, lines } = app([
      plugin("broken", {
        exporter: () => {
          throw new RangeError("secret detail");
        },
      }),
      plugin("slow", { exporter: () => new Promise(() => {}) }),
      plugin("fine", { exporter: () => [{ name: "t", format: "json", data: [] }] }),
      plugin("silent", {}),
      { ...plugin("off", { exporter: () => [] }), state: "disabled" } as LoadedPlugin,
    ]);
    const files = unzip(new Uint8Array(await (await api.request("/_tansu/export")).arrayBuffer()));
    expect([...files.keys()]).toEqual(["fine/t.json", "fine.json", "errors.json"]);
    expect(JSON.parse(files.get("errors.json") ?? "[]")).toEqual([
      { plugin: "broken", error: "RangeError" },
      { plugin: "slow", error: "TimeoutError" },
    ]);
    expect(lines.join("\n")).not.toContain("secret detail");
  });

  it("answers 500 when the backup, the import or its result fails", async () => {
    const throwing = plugin("throws", {
      importer: () => {
        throw new Error("no");
      },
    });
    const odd = plugin("odd", { importer: () => ({ inserted: -1 }) as never });
    const fine = plugin("fine", { importer: () => ({ inserted: 0, updated: 0, skipped: 0 }) });
    const { api, lines } = app([throwing, odd, fine]);
    for (const id of ["throws", "odd"]) {
      const response = await post(api, id);
      expect(response.status, id).toBe(500);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("import_failed");
    }
    expect(lines.filter((line) => line.includes("plugin import failed"))).toHaveLength(2);
    const noBackup = app([fine], async () => {
      throw new Error("disk full");
    });
    const response = await post(noBackup.api, "fine");
    expect(response.status).toBe(500);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("backup_failed");
    expect(await (await post(api, "fine")).json()).toEqual({
      plugin: "fine",
      result: { inserted: 0, updated: 0, skipped: 0 },
      backup: "tansu-change-x.sqlite",
    });
  });
});
