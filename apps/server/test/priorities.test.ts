import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineContract } from "@tansuhq/contracts";
import { createUser, type PasswordHasher, readProviderOrder } from "@tansuhq/core";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { type Booted, boot } from "../src/boot.ts";

// M5-01 end to end: the admin orders the providers of a contract with a
// priority, a consumer follows at once, and the order survives a restart.

const hasher: PasswordHasher = {
  hash: async (password) => `plain:${password}`,
  verify: async (password, encoded) => encoded === `plain:${password}`,
};
const tides = defineContract({
  id: "tides@1",
  kind: "query",
  cardinality: "multi",
  priority: true,
  methods: { height: { input: z.object({}), output: z.number().nullable() } },
});

const provider = (height: string) =>
  `export default { setup(api) { api.provide("tides@1", { height: () => ${height} }); } };\n`;
const READER = `let changes = 0;
export default { setup(api) {
  api.on("contract.changed", ({ contractId }) => { if (contractId === "tides@1") changes++; });
  api.routes((app) => app.get("/height", async (c) => c.json({ answer: await api.contracts.get("tides@1").height({}), changes })));
} };\n`;

let server: Booted | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

function layout(entries: Record<string, [manifest: object, entry: string]>) {
  const base = mkdtempSync(join(tmpdir(), "tansu-priorities-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const standardPluginsDir = join(base, "standard");
  for (const [id, [manifest, entry]] of Object.entries(entries)) {
    const dir = join(standardPluginsDir, id);
    mkdirSync(dir, { recursive: true });
    const tansu = { manifest: 1, id, kind: "domain", runtimes: ["node"], ...manifest };
    const pkg = { name: `tansu-plugin-${id}`, version: "1.0.0", type: "module", exports: { ".": "./index.js" } };
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...pkg, engines: { tansu: ">=0.0.0" }, tansu }));
    writeFileSync(join(dir, "index.js"), entry);
  }
  return async () => {
    await server?.close();
    const contracts = new Map([[tides.id, tides]]);
    server = await boot({ dataDir: join(base, "data"), webRoot, hasher, standardPluginsDir, contracts, log: () => {} });
    const username = `ada-${Math.random().toString(36).slice(2)}`;
    await createUser(server.database.db, hasher, { username, password: "fifteen characters", role: "admin" });
    const login = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password: "fifteen characters" }),
    });
    const headers = {
      Cookie: login.headers.get("Set-Cookie")?.split(";")[0] ?? "",
      "Content-Type": "application/json",
    };
    const { app } = server;
    const get = async (path: string) => (await app.request(`/api${path}`, { headers })).json();
    const order = (body: unknown, id = "tides@1") =>
      app.request(`/api/_tansu/contracts/${id}/order`, { method: "PUT", headers, body: JSON.stringify(body) });
    return { get, order };
  };
}

const PROVIDES = { provides: ["tides@1"] };

it("asks the providers in the admin's order, at once and after a restart", async () => {
  const start = layout({
    atlas: [PROVIDES, provider("1")],
    buoy: [PROVIDES, provider("2")],
    reader: [{ optional: ["tides@1"] }, READER],
  });
  const first = await start();
  expect(await first.get("/p/reader/height")).toEqual({ answer: { provider: "atlas", result: 1 }, changes: 0 });
  const chosen = { priorities: [{ contract: "tides@1", providers: ["buoy", "atlas"] }] };
  const response = await first.order({ order: ["buoy", "atlas"] });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(chosen);
  expect(await first.get("/p/reader/height")).toEqual({ answer: { provider: "buoy", result: 2 }, changes: 1 });

  const second = await start();
  expect(await second.get("/_tansu/contracts/priorities")).toEqual(chosen);
  expect(await second.get("/p/reader/height")).toMatchObject({ answer: { provider: "buoy" } });
});

it("refuses an order that is not of exactly the providers, and a contract without a choice", async () => {
  const start = layout({ atlas: [PROVIDES, provider("1")], buoy: [PROVIDES, provider("2")] });
  const { order } = await start();
  for (const body of [null, {}, { order: ["buoy"] }, { order: ["buoy", "buoy"] }, { order: ["buoy", "gone"] }])
    expect((await order(body)).status, JSON.stringify(body)).toBe(422);
  expect((await order({ order: [] }, "other@1")).status).toBe(404);
  expect(await readProviderOrder((server as Booted).database.db)).toEqual({});
});

it("lists nothing while one plugin provides it", async () => {
  const { get } = await layout({ atlas: [PROVIDES, provider("1")] })();
  expect(await get("/_tansu/contracts/priorities")).toEqual({ priorities: [] });
});
