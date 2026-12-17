import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { type ApiEnv, requireRole, writeGuard } from "../src/auth/http.ts";
import { hasRole } from "../src/auth/users.ts";

function guarded() {
  const app = new Hono();
  app.use(writeGuard());
  app.all("/x", (c) => c.json({ ok: true }));
  return app;
}

const json = { "Content-Type": "application/json" };

describe("writeGuard", () => {
  it("lets reads through without a content type", async () => {
    for (const method of ["GET", "HEAD", "OPTIONS"])
      expect((await guarded().request("/x", { method })).status).toBe(200);
  });

  it("accepts a JSON write, with or without a same-origin Sec-Fetch-Site", async () => {
    const app = guarded();
    expect((await app.request("/x", { method: "POST", headers: json, body: "{}" })).status).toBe(200);
    expect(
      (
        await app.request("/x", {
          method: "DELETE",
          headers: { "Content-Type": "application/json; charset=utf-8", "Sec-Fetch-Site": "same-origin" },
        })
      ).status,
    ).toBe(200);
  });

  it("rejects a form post and a write without a content type", async () => {
    const app = guarded();
    const form = await app.request("/x", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "a=1",
    });
    expect(form.status).toBe(415);
    expect(await form.json()).toEqual({
      error: { code: "unsupported_media_type", message: "writes must send Content-Type: application/json" },
    });
    expect((await app.request("/x", { method: "PUT" })).status).toBe(415);
    expect((await app.request("/x", { method: "POST", headers: { "Content-Type": "text/plain" } })).status).toBe(415);
  });

  it("rejects a cross-site or same-site write even when it is JSON", async () => {
    for (const site of ["cross-site", "same-site", "none"]) {
      const response = await guarded().request("/x", {
        method: "POST",
        headers: { ...json, "Sec-Fetch-Site": site },
        body: "{}",
      });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("cross_site");
    }
  });
});

describe("writeGuard with an upload route", () => {
  const upload = { path: "/upload", type: "application/vnd.sqlite3", maxBytes: 10 };
  function app() {
    const a = new Hono();
    a.use(writeGuard([upload]));
    a.post("/upload", (c) => c.json({ ok: true }));
    a.post("/x", (c) => c.json({ ok: true }));
    return a;
  }
  const file = { "Content-Type": "application/vnd.sqlite3" };

  it("accepts the route's own type there, and JSON as before", async () => {
    expect((await app().request("/upload", { method: "POST", headers: file, body: "x" })).status).toBe(200);
    expect((await app().request("/upload", { method: "POST", headers: json, body: "{}" })).status).toBe(200);
  });

  it("refuses that type elsewhere, other types there, and a cross-site upload", async () => {
    expect((await app().request("/x", { method: "POST", headers: file, body: "x" })).status).toBe(415);
    const form = { "Content-Type": "multipart/form-data; boundary=x" };
    expect((await app().request("/upload", { method: "POST", headers: form, body: "x" })).status).toBe(415);
    expect((await app().request("/upload", { method: "POST", body: "x" })).status).toBe(415);
    const cross = await app().request("/upload", {
      method: "POST",
      headers: { ...file, "Sec-Fetch-Site": "cross-site" },
      body: "x",
    });
    expect(cross.status).toBe(403);
  });
});

describe("requireRole", () => {
  function app(user: ApiEnv["Variables"]["user"]) {
    const a = new Hono<ApiEnv>();
    a.use((c, next) => {
      c.set("user", user);
      return next();
    });
    a.get("/admin", requireRole("admin"), (c) => c.text("ok"));
    a.get("/editor", requireRole("editor"), (c) => c.text("ok"));
    return a;
  }

  it("answers 401 without a user and 403 below the role", async () => {
    expect((await app(undefined).request("/editor")).status).toBe(401);
    const viewer = app({ id: 1, username: "v", role: "viewer" });
    expect((await viewer.request("/editor")).status).toBe(403);
    const editor = app({ id: 2, username: "e", role: "editor" });
    expect((await editor.request("/editor")).status).toBe(200);
    expect((await editor.request("/admin")).status).toBe(403);
    expect((await app({ id: 3, username: "a", role: "admin" }).request("/admin")).status).toBe(200);
  });

  it("ranks admin above editor above viewer", () => {
    expect(hasRole("admin", "viewer")).toBe(true);
    expect(hasRole("editor", "admin")).toBe(false);
    expect(hasRole("viewer", "viewer")).toBe(true);
  });
});
