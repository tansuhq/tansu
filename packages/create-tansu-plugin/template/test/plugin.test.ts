import { checkSpecRoutes, checkTableOwnership, createHarness } from "@tansuhq/sdk/testing";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.ts";
import { notes } from "../src/schema.ts";

// Runs the plugin on the SDK's harness: an in-memory SQLite with the
// migrations applied, a fixed clock and a request helper for its routes.

const dir = new URL("..", import.meta.url).pathname;
const editor = { id: 2, role: "editor" } as const;
const viewer = { id: 3, role: "viewer" } as const;
const post = (text: unknown, user: { id: number; role: "editor" | "viewer" } = editor) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ text }),
  user,
});

describe("__PLUGIN_ID__", () => {
  it("mirrors the migrations in its Drizzle tables", async () => {
    const harness = await createHarness({ dir, plugin });
    const columns = harness.sql.all(`PRAGMA table_info(${getTableConfig(notes).name})`) as { name: string }[];
    expect(columns.map((column) => column.name)).toEqual(getTableConfig(notes).columns.map((column) => column.name));
    harness.close();
  });

  it("answers every route its pages and widgets name, and names no table but its own", async () => {
    const harness = await createHarness({ dir, plugin });
    expect(await checkSpecRoutes(harness, dir)).toEqual([]);
    expect(await checkTableOwnership(dir)).toEqual([]);
    harness.close();
  });

  it("stores a note an editor writes, dated by the instance's clock, and lists the latest first", async () => {
    const harness = await createHarness({ dir, plugin, now: "2026-03-04T10:00:00Z" });
    expect((await harness.request("/notes", post("first"))).status).toBe(201);
    expect((await harness.request("/notes", post("  second  "))).status).toBe(201);
    const table = await (await harness.request("/table/notes", { user: viewer })).json();
    expect(table).toEqual({
      rows: [
        { id: 2, text: "second", createdOn: "2026-03-04" },
        { id: 1, text: "first", createdOn: "2026-03-04" },
      ],
      nextCursor: null,
    });
    expect(await (await harness.request("/kpi/count", { user: viewer })).json()).toEqual({ value: 2 });
    harness.close();
  });

  it("shows only as many notes as the limit setting says", async () => {
    const harness = await createHarness({ dir, plugin, config: { limit: 1 } });
    await harness.request("/notes", post("first"));
    await harness.request("/notes", post("second"));
    const { rows } = (await (await harness.request("/table/notes")).json()) as { rows: { text: string }[] };
    expect(rows.map((row) => row.text)).toEqual(["second"]);
    harness.close();
  });

  it("refuses an empty or a long note with the field's message, and a body without text", async () => {
    const harness = await createHarness({ dir, plugin });
    for (const text of ["   ", "x".repeat(281)]) {
      const response = await harness.request("/notes", post(text));
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        error: { code: "validation", fields: { text: "__PLUGIN_ID__:form.textInvalid" } },
      });
    }
    expect((await harness.request("/notes", post(3))).status).toBe(400);
    harness.close();
  });

  it("lets a viewer read but not write, and only an admin clear the notes", async () => {
    const harness = await createHarness({ dir, plugin });
    expect((await harness.request("/notes", post("no", viewer))).status).toBe(403);
    await harness.request("/notes", post("kept"));
    expect((await harness.request("/notes", { method: "DELETE", user: editor })).status).toBe(403);
    expect((await harness.request("/notes", { method: "DELETE" })).status).toBe(204);
    expect(await (await harness.request("/kpi/count")).json()).toEqual({ value: 0 });
    expect((await harness.request("/kpi/count", { user: null })).status).toBe(401);
    harness.close();
  });
});
