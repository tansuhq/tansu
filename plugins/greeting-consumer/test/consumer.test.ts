import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHarness } from "@tansuhq/sdk/testing";
import { chartDataSchema, resolveSpec, rowForm } from "@tansuhq/ui/spec";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;
const providers = { "greeting@1": { hello: ({ name }: { name: string }) => ({ text: `Hi ${name}` }) } };

describe("greeting-consumer", () => {
  it("answers GET /message with the provider's greeting for the name asked", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const response = await harness.request("/message?name=Ada", { user: { id: 3, role: "viewer" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "Hi Ada" });
    harness.close();
  });

  it("shouts once the shout setting is on, without a restart", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    await harness.dispatch("config.changed", { config: { shout: true } });
    expect(await (await harness.request("/message?name=Ada")).json()).toEqual({ text: "HI ADA" });
    harness.close();
  });

  it("exports its names as CSV and its counter as JSON, and imports the names it lacks", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    await harness.request("/message?name=Ada");
    const exported = await harness.runExport();
    expect(exported).toMatchObject({ format: "tansu-plugin-export", version: 1, plugin: "greeting-consumer" });
    const [names, stats] = exported.tables;
    expect(names).toMatchObject({ name: "names", format: "csv" });
    expect(names?.format === "csv" ? names.rows[0] : null).toEqual({ id: 1, name: "Ada", version: 1 });
    expect(stats).toEqual({ name: "stats", format: "json", data: { served: 1 } });

    const file = {
      ...exported,
      tables: [{ name: "names", format: "csv", rows: [{ name: "Ada" }, { name: " Hedy " }, { name: "" }, { id: 9 }] }],
    };
    expect(await harness.runImport(file)).toEqual({ inserted: 1, updated: 0, skipped: 3 });
    const again = await harness.runExport();
    expect(again.tables[0]?.format === "csv" ? again.tables[0].rows.at(-1) : null).toMatchObject({ name: "Hedy" });
    expect(await harness.runImport({ ...exported, tables: [] })).toEqual({ inserted: 0, updated: 0, skipped: 0 });
    harness.close();
  });

  it("greets the world when no name is given", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    expect(await (await harness.request("/message")).json()).toEqual({ text: "Hi world" });
    harness.close();
  });

  it("turns a name the contract refuses into a 400", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const response = await harness.request(`/message?name=${"x".repeat(101)}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_input", message: "the name must be 1 to 100 characters" },
    });
    harness.close();
  });

  it("lets a provider failure through as a server error", async () => {
    const broken = { "greeting@1": { hello: () => ({ text: "" }) } };
    const harness = await createHarness({ dir, plugin, providers: broken });
    expect((await harness.request("/message?name=Ada")).status).toBe(500);
    harness.close();
  });

  it("needs a signed-in user", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    expect((await harness.request("/message", { user: null })).status).toBe(401);
    harness.close();
  });
});

describe("greeting-consumer's ui data", () => {
  it("counts the greetings served, against the count before the latest one", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    expect(await (await harness.request("/kpi/served")).json()).toEqual({ value: 0, previous: 0 });
    await harness.request("/message");
    await harness.request("/message?name=Ada");
    await harness.request(`/message?name=${"x".repeat(101)}`);
    expect(await (await harness.request("/kpi/served")).json()).toEqual({ value: 2, previous: 1 });
    expect(await (await harness.request("/kpi/served")).json()).toEqual({ value: 2, previous: 1 });
    harness.close();
  });

  it("measures a greeting, and says the weather is unavailable", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    expect(await (await harness.request("/kpi/length?name=Ada")).json()).toEqual({ value: 6 });
    expect(await (await harness.request("/kpi/length")).json()).toEqual({ value: 8 });
    expect(await (await harness.request("/kpi/weather")).json()).toEqual({
      unavailable: "greeting-consumer:kpi.noWeather",
    });
    harness.close();
  });

  it("pages its table of greetings by cursor, sorted by name or length either way", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const page = async (query: string) => (await harness.request(`/table/greetings?${query}`)).json();
    const first = await page("limit=5&sort=name&direction=asc");
    expect(first.rows.map((row: { name: string }) => row.name)).toEqual(["Ada", "Alan", "Barbara", "Donald", "Edsger"]);
    expect(first.rows[0]).toEqual({
      id: 1,
      version: 1,
      name: "Ada",
      text: "Hi Ada",
      length: 6,
      sourceUrl: "https://example.org/names/1",
    });
    expect(first.rows[1]).toEqual({ id: 3, version: 1, name: "Alan", text: "Hi Alan", length: 7 });
    expect(first.nextCursor).toBe("5");
    const last = await page("limit=5&cursor=10");
    expect(last.rows.map((row: { name: string }) => row.name)).toEqual(["Radia", "Tim"]);
    expect(last.nextCursor).toBeNull();
    const longest = await page("sort=length&direction=desc&limit=1");
    expect(longest.rows[0].name).toBe("Margaret");
    expect((await page("")).rows).toHaveLength(12);
    expect((await harness.request("/table/greetings?cursor=-1")).status).toBe(400);
    harness.close();
  });

  it("adds a name through its form, refusing one already there field by field", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const post = (body: unknown) =>
      harness.request("/names", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const added = await post({ name: " Hedy " });
    expect(added.status).toBe(201);
    expect(await added.json()).toEqual({ id: 13 });
    const rows = (await (await harness.request("/table/greetings?sort=name")).json()).rows;
    expect(rows.map((row: { name: string }) => row.name)).toContain("Hedy");
    const taken = await post({ name: "ada" });
    expect(taken.status).toBe(422);
    expect(await taken.json()).toEqual({
      error: {
        code: "validation",
        message: "some fields are not valid",
        fields: { name: "greeting-consumer:form.taken" },
      },
    });
    for (const bad of [{ name: "" }, { name: "x".repeat(41) }, { name: 3 }, null])
      expect((await post(bad)).status).toBe(400);
    harness.close();
  });

  it("charts each name's length against its greeting's", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const body = await (await harness.request("/chart/lengths")).json();
    expect(body.x.slice(0, 2)).toEqual(["Ada", "Grace"]);
    expect(body.series).toEqual([
      { key: "greeting", values: expect.arrayContaining([6, 8]) },
      { key: "name", values: expect.arrayContaining([3, 5]) },
    ]);
    expect(body.series[0].values).toHaveLength(body.x.length);
    harness.close();
  });

  it("groups names by first letter for its pie, treemap and sankey, keeping each letter's order", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const get = async (path: string) => (await harness.request(path)).json();
    const pie = await get("/chart/letters");
    expect(pie.items.slice(0, 3)).toEqual([
      { key: "A", label: "A", value: 2, order: 1 },
      { key: "G", label: "G", value: 1, order: 2 },
      { key: "E", label: "E", value: 1, order: 3 },
    ]);
    const tree = await get("/chart/letter-tree");
    expect(tree.items[0].children).toEqual([
      { key: "Ada", label: "Ada", value: 1 },
      { key: "Alan", label: "Alan", value: 1 },
    ]);
    const flow = await get("/chart/name-flow");
    expect(flow.nodes).toContainEqual({ key: "short", label: "1-4" });
    expect(flow.links).toContainEqual({ source: "letter-A", target: "short", value: 2 });
    expect(flow.links).toContainEqual({ source: "letter-G", target: "long", value: 1 });
    expect(chartDataSchema("pie").safeParse(pie).success).toBe(true);
    expect(chartDataSchema("treemap").safeParse(tree).success).toBe(true);
    expect(chartDataSchema("sankey").safeParse(flow).success).toBe(true);
    harness.close();
  });

  it("renames through the table's edit form, refusing a stale version, a taken name and the read-only row", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const patch = (body: unknown) =>
      harness.request("/names", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const renamed = await patch({ id: 2, version: 1, name: "Hopper" });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ id: 2, version: 2 });
    expect((await patch({ id: 2, version: 1, name: "Grace" })).status).toBe(409);
    expect((await patch({ id: 2, version: 2, name: "alan" })).status).toBe(422);
    for (const bad of [
      { id: 1, version: 1, name: "Lovelace" },
      { id: 99, version: 1, name: "X" },
      { id: 3, version: 1, name: "" },
    ])
      expect((await patch(bad)).status).toBe(400);
    const rows = (await (await harness.request("/table/greetings?sort=name")).json()).rows;
    expect(rows.map((row: { name: string }) => row.name)).toContain("Hopper");
    harness.close();
  });

  it("lets editors count renames and only admins reset the names", async () => {
    const harness = await createHarness({ dir, plugin, providers });
    const as = (role: "viewer" | "editor" | "admin") => ({ user: { id: 5, role } });
    await harness.request("/names", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: 2, version: 1, name: "Hopper" }),
    });
    expect((await harness.request("/names/renames", as("viewer"))).status).toBe(403);
    expect(await (await harness.request("/names/renames", as("editor"))).json()).toEqual({ renames: 1 });
    expect((await harness.request("/names", { method: "DELETE", ...as("editor") })).status).toBe(403);
    expect((await harness.request("/names", { method: "DELETE", ...as("admin") })).status).toBe(204);
    expect(await (await harness.request("/names/renames", as("admin"))).json()).toEqual({ renames: 0 });
    const rows = (await (await harness.request("/table/greetings?sort=name")).json()).rows;
    expect(rows.map((row: { name: string }) => row.name)).not.toContain("Hopper");
    harness.close();
  });

  it("ships page and widget specs the shell accepts", () => {
    const read = (path: string) => JSON.parse(readFileSync(join(dir, path), "utf8"));
    const page = resolveSpec("page", "ui/greetings.page.json", read);
    expect(page).toMatchObject({ ok: true });
    const blocks = page.ok && page.spec.type === "page" ? page.spec.blocks : [];
    const table = blocks.find(({ block }) => block.type === "table")?.block;
    expect(table && table.type === "table" ? rowForm(table, "edit")?.submit.method : null).toBe("PATCH");
    expect(resolveSpec("widget", "ui/served.kpi.json", read)).toMatchObject({ ok: true });
  });
});
