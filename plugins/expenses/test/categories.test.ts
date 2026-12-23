import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/index.ts";
import { STARTER_CATEGORIES } from "../src/starter-categories.ts";

const dir = new URL("..", import.meta.url).pathname;
const editor = { id: 2, role: "editor" } as const;
const viewer = { id: 3, role: "viewer" } as const;
type Row = { id: number; name: string; fixed: boolean; version: number; transactions: number };

let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
});
afterEach(() => harness.close());

const list = async (from = harness) =>
  ((await (await from.request("/categories", { user: viewer })).json()) as { rows: Row[] }).rows;
const send = async (method: string, body: unknown, user: typeof editor | typeof viewer = editor) => {
  const response = await harness.request("/categories", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    user,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};
const spend = (categoryId: number, times = 1) => {
  for (let i = 0; i < times; i++)
    harness.sql.all(
      "INSERT INTO expenses_transactions (date, precision, amount, category_id) VALUES ('2030-01-10', 'day', 100, ?)",
      categoryId,
    );
};

describe("the starter categories", () => {
  it("are there on first use, in the instance's language and in order", async () => {
    expect((await list()).map(({ name, fixed }) => ({ name, fixed }))).toEqual(
      STARTER_CATEGORIES.map(({ en, fixed }) => ({ name: en, fixed })),
    );
    const italian = await createHarness({ dir, plugin, instance: { language: "it" } });
    expect((await list(italian)).map(({ name }) => name)).toEqual(STARTER_CATEGORIES.map(({ it }) => it));
    italian.close();
    const other = await createHarness({ dir, plugin, instance: { language: "fr" } });
    expect((await list(other))[0]?.name).toBe("Housing");
    other.close();
  });

  it("are added once, even when the first requests come together", async () => {
    const lists = await Promise.all([list(), list(), list()]);
    for (const rows of lists) expect(rows).toHaveLength(STARTER_CATEGORIES.length);
  });

  it("do not come back once the user removed them, not even after a restart", async () => {
    for (const { id, version } of await list()) expect((await send("DELETE", { id, version })).status).toBe(200);
    expect(await list()).toEqual([]);
    // A restart: the plugin sets up again on the same database.
    const { categoryStore } = await import("../src/categories.ts");
    expect(await categoryStore(harness.api, () => {}).list()).toEqual([]);
  });

  it("are tried again when adding them failed", async () => {
    harness.sql.exec("ALTER TABLE expenses_flags RENAME TO expenses_flags_away");
    expect((await harness.request("/categories")).status).toBe(500);
    harness.sql.exec("ALTER TABLE expenses_flags_away RENAME TO expenses_flags");
    expect(await list()).toHaveLength(STARTER_CATEGORIES.length);
  });

  it("have distinct names in both languages", () => {
    for (const language of ["en", "it"] as const)
      expect(new Set(STARTER_CATEGORIES.map((starter) => starter[language])).size).toBe(STARTER_CATEGORIES.length);
  });
});

describe("the category routes", () => {
  it("add a category at the end of the order and offer it as an option", async () => {
    const added = await send("POST", { name: "  Garden ", fixed: true });
    expect(added.status).toBe(201);
    const rows = await list();
    expect(rows.at(-1)).toEqual({ id: added.body.id, name: "Garden", fixed: true, version: 1, transactions: 0 });
    const options = (await (await harness.request("/categories/options")).json()) as unknown[];
    expect(options.at(-1)).toEqual({ value: added.body.id, label: "Garden" });
  });

  it("rename and flag a category, once per version", async () => {
    const [first] = await list();
    const edit = { id: first?.id, version: 1, name: "Home", fixed: false };
    expect(await send("PATCH", edit)).toEqual({ status: 200, body: { id: first?.id, version: 2 } });
    expect((await list())[0]).toMatchObject({ name: "Home", fixed: false, version: 2 });
    expect(await send("PATCH", edit)).toMatchObject({ status: 409, body: { error: { code: "stale_version" } } });
    // Its own name in another case is not taken.
    expect((await send("PATCH", { ...edit, version: 2, name: "HOME" })).status).toBe(200);
  });

  it("refuse a missing, long or taken name on the field", async () => {
    const [first] = await list();
    for (const [name, key] of [
      ["  ", "categoryName"],
      ["x".repeat(101), "categoryName"],
      [" groceries", "categoryTaken"],
    ]) {
      const error = { error: { code: "validation", fields: { name: `expenses:errors.${key}` } } };
      expect(await send("POST", { name })).toMatchObject({ status: 422, body: error });
      expect(await send("PATCH", { id: first?.id, version: 1, name })).toMatchObject({ status: 422, body: error });
    }
  });

  it("delete a category with expenses only when another takes them over", async () => {
    const [first, second] = (await list()) as [Row, Row];
    spend(first.id, 3);
    expect((await list())[0]?.transactions).toBe(3);
    const target = { id: first.id, version: 1 };
    const refused = (key: string) => ({
      status: 422,
      body: { error: { code: "validation", fields: { moveTo: `expenses:errors.${key}` } } },
    });
    expect(await send("DELETE", target)).toMatchObject(refused("categoryInUse"));
    expect(await send("DELETE", { ...target, moveTo: first.id })).toMatchObject(refused("categoryTarget"));
    expect(await send("DELETE", { ...target, moveTo: 9999 })).toMatchObject(refused("categoryTarget"));
    expect((await send("DELETE", { ...target, version: 7, moveTo: second.id })).status).toBe(409);
    expect((await list())[0]?.transactions).toBe(3);
    expect(await send("DELETE", { ...target, moveTo: second.id })).toEqual({ status: 200, body: { moved: 3 } });
    expect((await list())[0]).toMatchObject({ id: second.id, transactions: 3 });
  });

  it("answer 404 for an unknown category and 400 for a malformed body", async () => {
    expect((await send("PATCH", { id: 9999, version: 1, name: "X" })).status).toBe(404);
    expect((await send("DELETE", { id: 9999, version: 1 })).status).toBe(404);
    for (const [method, body] of [
      ["POST", { name: 3 }],
      ["POST", { name: "X", fixed: "yes" }],
      ["POST", [1]],
      ["PATCH", { name: "X" }],
      ["PATCH", { id: 1, version: 1 }],
      ["DELETE", { id: "1", version: 1 }],
      ["DELETE", { id: 1, version: 1, moveTo: "2" }],
    ] as const)
      expect((await send(method, body)).status, `${method} ${JSON.stringify(body)}`).toBe(400);
  });

  it("let a viewer read and not write", async () => {
    expect(await list()).toHaveLength(STARTER_CATEGORIES.length);
    expect((await send("POST", { name: "Garden" }, viewer)).status).toBe(403);
  });
});
