import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { API_BODY_LIMIT, apiErrors, errorBody, scopeOf } from "../src/http-errors.ts";

function app(lines: string[] = []) {
  const api = new Hono();
  apiErrors(api, (line) => lines.push(line));
  api.get("/boom", () => {
    throw Object.assign(new Error("secret detail at /srv/tansu/file.ts:12"), { code: "E_BOOM" });
  });
  api.post("/echo", async (c) => c.json(await c.req.json()));
  return api;
}

describe("the API's error answers", () => {
  it("build the documented shape", () => {
    expect(errorBody("not_found", "no such endpoint")).toEqual({
      error: { code: "not_found", message: "no such endpoint" },
    });
  });

  it("answer an unknown path or method with a shaped 404", async () => {
    for (const [method, path] of [
      ["GET", "/nothing"],
      ["DELETE", "/boom"],
    ] as const) {
      const response = await app().request(path, { method });
      expect(response.status, path).toBe(404);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual(errorBody("not_found", "no such endpoint"));
    }
  });

  it("answer a throwing handler with a shaped 500, no stack trace, and log only the error's name and code", async () => {
    const lines: string[] = [];
    const response = await app(lines).request("/boom?account=x");
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual(errorBody("internal_error", "the server failed to answer"));
    expect(text).not.toContain("secret detail");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toEqual({
      level: "error",
      message: "request failed",
      method: "GET",
      scope: "/boom",
      error: { name: "Error", code: "E_BOOM" },
    });
    expect(lines[0]).not.toContain("secret detail");
    expect(lines[0]).not.toContain("account");
  });

  it("cut a path to its scope", () => {
    expect(scopeOf("/api/p/expenses/merchants/Some%20Shop")).toBe("/api/p/expenses");
    expect(scopeOf("/api/_tansu/login")).toBe("/api/_tansu/login");
    expect(scopeOf("/api")).toBe("/api");
  });

  it("give an upload route its own limit, and only that route", async () => {
    const api = new Hono();
    apiErrors(api, undefined, [{ path: "/upload", type: "application/vnd.sqlite3", maxBytes: 2 * API_BODY_LIMIT }]);
    api.post("/upload", async (c) => c.json({ bytes: (await c.req.arrayBuffer()).byteLength }));
    api.post("/echo", async (c) => c.json({ bytes: (await c.req.arrayBuffer()).byteLength }));
    const body = "a".repeat(API_BODY_LIMIT + 1);
    const fits = await api.request("/upload", { method: "POST", body });
    expect(await fits.json()).toEqual({ bytes: API_BODY_LIMIT + 1 });
    expect((await api.request("/echo", { method: "POST", body })).status).toBe(413);
    const over = await api.request("/upload", { method: "POST", body: "a".repeat(2 * API_BODY_LIMIT + 1) });
    expect(over.status).toBe(413);
    expect(await over.json()).toEqual(errorBody("payload_too_large", "this upload is limited to 2 MiB"));
  });

  it("refuse a body over the limit with a shaped 413, before the handler reads it", async () => {
    const big = JSON.stringify({ x: "a".repeat(API_BODY_LIMIT) });
    const response = await app().request("/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: big,
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual(errorBody("payload_too_large", `request bodies are limited to 1 MiB`));
    const small = await app().request("/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"a":1}',
    });
    expect(await small.json()).toEqual({ a: 1 });
  });

  it("work without a log", async () => {
    const api = new Hono();
    apiErrors(api);
    api.get("/x", () => {
      throw new Error("x");
    });
    expect((await api.request("/x")).status).toBe(500);
  });
});
