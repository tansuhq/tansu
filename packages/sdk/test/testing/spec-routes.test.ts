import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { definePlugin } from "../../src/host-api.ts";
import { requireRole } from "../../src/roles.ts";
import { invalidInput } from "../../src/rows.ts";
import { createHarness } from "../../src/testing/harness.ts";
import { checkSpecRoutes } from "../../src/testing/spec-routes.ts";

const widget = (path: string, extra = {}) => ({ spec: 1, type: "kpi", title: "tides:kpi", data: { path }, ...extra });
const form = (method: string, path: string, fields: unknown[] = []) => ({
  spec: 1,
  type: "form",
  fields,
  submit: { method, path, label: "tides:send" },
});

/** A plugin package whose one page has these blocks; a string names one of `files`. */
function pack(blocks: unknown[], { files = {}, role }: { files?: Record<string, unknown>; role?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tansu-spec-routes-"));
  mkdirSync(join(dir, "ui"));
  const page = { spec: 1, type: "page", title: "tides:page", blocks: blocks.map((block) => ({ block })) };
  for (const [name, spec] of Object.entries({ ...files, "ui/log.page.json": page, "ui/high.kpi.json": widget("high") }))
    writeFileSync(join(dir, name), JSON.stringify(spec));
  const ui = {
    pages: [{ id: "log", title: "tides:page", spec: "ui/log.page.json", ...(role ? { role } : {}) }],
    widgets: [{ id: "high", title: "tides:kpi", spec: "ui/high.kpi.json", size: { w: 3, h: 1 } }],
  };
  const tansu = { manifest: 1, id: "tides", kind: "domain", runtimes: ["node"], ui };
  const manifest = { name: "tansu-plugin-tides", version: "1.0.0", engines: { tansu: "*" }, tansu };
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  return dir;
}

const seen: string[] = [];
const plugin = definePlugin({
  setup(api) {
    api.routes((app) => {
      app.get("/high", (c) => c.json({ value: 3 }));
      app.get("/entries", (c) => {
        seen.push(new URL(c.req.url).search);
        return c.json({ rows: [] });
      });
      app.get("/audit", requireRole("admin"), (c) => c.json({ value: 1 }));
      app.patch("/entries", (c) => invalidInput(c, "id and version are the row's"));
      app.post("/crash", () => {
        throw new Error("no tide");
      });
    });
  },
});

async function check(...args: Parameters<typeof pack>) {
  const dir = pack(...args);
  const harness = await createHarness({ dir, plugin });
  const problems = await checkSpecRoutes(harness, dir);
  harness.close();
  return problems;
}

describe("checkSpecRoutes", () => {
  it("accepts a page whose routes answer, and sends what the shell sends", async () => {
    const table = {
      type: "table",
      data: { path: "entries", params: { kind: "spring", from: { filter: "period.from" } } },
      sort: { field: "day", direction: "desc" },
      paging: "cursor",
      edit: { form: "ui/edit.form.json" },
    };
    seen.length = 0;
    expect(await check([table], { files: { "ui/edit.form.json": form("PATCH", "entries") } })).toEqual([]);
    expect(seen).toEqual(["?kind=spring&limit=50&sort=day&direction=desc"]);
  });

  it("names the file of a data path, an option path or a form that no route takes", async () => {
    const select = { name: "harbour", input: "select", options: { path: "harbours" } };
    const blocks = ["ui/low.kpi.json", form("POST", "entries", [select])];
    const files = {
      "ui/low.kpi.json": widget("low"),
      "ui/edit.form.json": form("PUT", "entries"),
      "ui/entries.table.json": { type: "table", data: { path: "entries" }, edit: { form: "ui/edit.form.json" } },
    };
    expect(await check([...blocks, "ui/entries.table.json"], { files })).toEqual([
      "ui/low.kpi.json: GET low answers 404 to a viewer",
      "ui/log.page.json: POST entries answers 404",
      "ui/log.page.json: GET harbours answers 404 to a viewer",
      "ui/edit.form.json: PUT entries answers 404",
    ]);
  });

  it("asks as the page's lowest role, and reports a form that breaks its route", async () => {
    const audit = widget("audit");
    expect(await check([audit])).toEqual(["ui/log.page.json: GET audit answers 403 to a viewer"]);
    expect(await check([audit], { role: "admin" })).toEqual([]);
    expect(await check([form("POST", "crash")])).toEqual(["ui/log.page.json: POST crash answers 500"]);
  });
});
