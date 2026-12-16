import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API_BODY_LIMIT } from "@tansuhq/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Booted, boot } from "../src/boot.ts";

// Every error the booted API can answer, whichever part of it answers,
// has the documented shape: { error: { code, message } } as JSON.

const booted: Booted[] = [];
afterEach(async () => {
  for (const server of booted.splice(0)) await server.close();
});

async function start() {
  const base = mkdtempSync(join(tmpdir(), "tansu-errors-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  const server = await boot({ dataDir: join(base, "data"), webRoot });
  booted.push(server);
  return server;
}

const json = { "Content-Type": "application/json" };

describe("the API's errors through boot", () => {
  it("all answer { error: { code, message } } as JSON", async () => {
    const server = await start();
    const cases: [string, RequestInit, number, string][] = [
      ["/api/nothing", {}, 404, "not_found"],
      ["/api/_tansu/me", { method: "PATCH", headers: json, body: "{}" }, 404, "not_found"],
      ["/api/_tansu/me", {}, 401, "unauthenticated"],
      ["/api/_tansu/login", { method: "POST", body: "{}" }, 415, "unsupported_media_type"],
      [
        "/api/_tansu/login",
        { method: "POST", headers: { ...json, "Sec-Fetch-Site": "cross-site" }, body: "{}" },
        403,
        "cross_site",
      ],
      [
        "/api/_tansu/login",
        { method: "POST", headers: json, body: JSON.stringify({ x: "a".repeat(API_BODY_LIMIT) }) },
        413,
        "payload_too_large",
      ],
      ["/api/_tansu/plugins/install", { method: "POST", headers: json, body: "{}" }, 401, "unauthenticated"],
      ["/api/_tansu/locales/nobody/en", {}, 404, "not_found"],
      ["/api/p/nobody/anything", {}, 404, "not_found"],
    ];
    for (const [path, init, status, code] of cases) {
      const response = await server.app.request(path, init);
      const label = `${init.method ?? "GET"} ${path}`;
      expect(response.status, label).toBe(status);
      expect(response.headers.get("content-type"), label).toContain("application/json");
      const body = (await response.json()) as { error: { code: unknown; message: unknown } };
      expect(Object.keys(body), label).toEqual(["error"]);
      expect(body.error.code, label).toBe(code);
      expect(typeof body.error.message, label).toBe("string");
    }
  });
});
