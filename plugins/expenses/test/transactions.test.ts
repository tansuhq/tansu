import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;
const editor = { id: 2, role: "editor" } as const;
const viewer = { id: 3, role: "viewer" } as const;
type Row = { id: number; version: number; date: string; amount: number; merchant: string | null } & Record<
  string,
  unknown
>;
type Page = { rows: Row[]; nextCursor: string | null };

let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
});
afterEach(() => harness.close());

const get = (query: Record<string, string | number> = {}) =>
  harness.request(`/transactions?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`, {
    user: viewer,
  });
const page = async (query?: Record<string, string | number>) => (await (await get(query)).json()) as Page;
const send = async (method: string, body: unknown, user: typeof editor | typeof viewer = editor) => {
  const response = await harness.request("/transactions", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    user,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};
const expense = { date: "2030-01-15", amount: 1250, categoryId: 3, merchant: "Corner shop", description: null };
const add = async (values: Partial<typeof expense> = {}) =>
  (await send("POST", { ...expense, ...values })).body.id as number;
/** A row as ingestion writes it. */
const connectorRow = async (source: string) => {
  await get();
  harness.sql.all(
    "INSERT INTO expenses_transactions (date, precision, amount, category_id, source, external_id) VALUES ('2030-02-01', 'month', 900, 1, ?, 'x-1')",
    source,
  );
  return (await page()).rows.find((row) => row.sourceUrl === source) as Row;
};

describe("the transaction log", () => {
  it("gives a row with its category's name, and no more than the table needs", async () => {
    const id = await add({ merchant: "  Corner shop " });
    expect(await page()).toEqual({
      rows: [{ ...expense, id, version: 1, precision: "day", category: "Groceries" }],
      nextCursor: null,
    });
  });

  it("visits every row once with any sort, even with ties and rows added on the way", async () => {
    for (let i = 0; i < 23; i++)
      await add({
        date: `2030-01-${String((i % 5) + 1).padStart(2, "0")}`,
        amount: (i % 4) * 100 - 100,
        categoryId: (i % 3) + 1,
        merchant: i % 6 === 0 ? (null as never) : `Shop ${"abC".charAt(i % 3)}`,
      });
    const all = (await page()).rows.map((row) => row.id).sort((a, b) => a - b);
    expect(all).toHaveLength(23);
    for (const sort of ["date", "amount", "category", "merchant"])
      for (const direction of ["asc", "desc"]) {
        const rows: Row[] = [];
        let cursor: string | null = "";
        while (cursor !== null) {
          const next: Page = await page({ sort, direction, limit: 4, cursor });
          expect(next.rows.length).toBeLessThanOrEqual(4);
          rows.push(...next.rows);
          cursor = next.nextCursor;
        }
        expect(
          rows.map((row) => row.id).sort((a, b) => a - b),
          `${sort} ${direction}`,
        ).toEqual(all);
        const values = rows.map((row) => String(row[sort] ?? "").toLowerCase());
        const sorted =
          sort === "amount"
            ? [...values].sort((a, b) => Number(a) - Number(b))
            : [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        expect(values, `${sort} ${direction}`).toEqual(direction === "asc" ? sorted : sorted.reverse());
      }

    const first = await page({ limit: 10 });
    await add({ date: "2030-12-31" });
    const second = await page({ limit: 10, cursor: first.nextCursor as string });
    expect(new Set([...first.rows, ...second.rows].map((row) => row.id)).size).toBe(20);
  });

  it("filters by an inclusive month range and by category", async () => {
    for (const date of ["2030-01-31", "2030-02-01", "2030-02-28", "2030-03-01"]) await add({ date });
    await add({ date: "2030-02-10", categoryId: 1 });
    const dates = async (query: Record<string, string | number>) =>
      (await page({ ...query, direction: "asc" })).rows.map((row) => row.date);
    expect(await dates({ from: "2030-02", to: "2030-02" })).toEqual(["2030-02-01", "2030-02-10", "2030-02-28"]);
    expect(await dates({ from: "2030-02", categoryId: 3 })).toEqual(["2030-02-01", "2030-02-28", "2030-03-01"]);
    expect(await dates({ to: "2030-01", categoryId: "" })).toEqual(["2030-01-31"]);
  });

  it("refuses a query it cannot read", async () => {
    for (const query of [
      { sort: "id" },
      { sort: "toString" },
      { direction: "up" },
      { limit: 0 },
      { limit: 501 },
      { cursor: "nope" },
      { cursor: "[1]" },
      { cursor: '[1,"2"]' },
      { sort: "amount", cursor: '["2030-01-01",2]' },
      { from: "2030-13" },
      { to: "2030-01-01" },
      { categoryId: "x" },
    ])
      expect((await get(query as Record<string, string | number>)).status, JSON.stringify(query)).toBe(400);
  });
});

describe("writing an expense", () => {
  it("changes and deletes a row, once per version", async () => {
    const id = await add();
    const edit = { ...expense, id, version: 1, amount: -300, merchant: "" };
    expect(await send("PATCH", edit)).toEqual({ status: 200, body: { id, version: 2 } });
    expect((await page()).rows[0]).toMatchObject({ amount: -300, merchant: null, version: 2 });
    const stale = { status: 409, body: { error: { code: "stale_version" } } };
    expect(await send("PATCH", edit)).toMatchObject(stale);
    expect(await send("DELETE", { id, version: 1 })).toMatchObject(stale);
    expect((await send("DELETE", { id, version: 2 })).status).toBe(200);
    expect((await page()).rows).toEqual([]);
    expect((await send("PATCH", { ...edit, version: 2 })).status).toBe(404);
    expect((await send("DELETE", { id, version: 2 })).status).toBe(404);
  });

  it("lets one of two writes at the same version through", async () => {
    const id = await add();
    const writes = await Promise.all([
      send("PATCH", { ...expense, id, version: 1, amount: 1 }),
      send("PATCH", { ...expense, id, version: 1, amount: 2 }),
      send("DELETE", { id, version: 1 }),
    ]);
    expect(writes.filter(({ status }) => status === 200)).toHaveLength(1);
  });

  it("names every field that is wrong", async () => {
    const wrong = {
      date: "2030-02-30",
      amount: 12.5,
      categoryId: 9999,
      merchant: "x".repeat(201),
      description: 3,
    };
    const fields = {
      date: "expenses:errors.date",
      amount: "expenses:errors.amount",
      categoryId: "expenses:errors.category",
      merchant: "expenses:errors.merchant",
      description: "expenses:errors.description",
    };
    const refused = { status: 422, body: { error: { code: "validation", fields } } };
    expect(await send("POST", wrong)).toMatchObject(refused);
    const id = await add();
    expect(await send("PATCH", { ...wrong, id, version: 1 })).toMatchObject(refused);
    expect((await send("POST", {})).body.error).toMatchObject({
      fields: { date: fields.date, amount: fields.amount, categoryId: fields.categoryId },
    });
    expect((await send("PATCH", { ...expense, id })).status).toBe(400);
    expect((await send("DELETE", { id })).status).toBe(400);
  });

  it("keeps a month-only date's precision until the date changes", async () => {
    const id = await add({ date: "2030-03-01" });
    harness.sql.exec("UPDATE expenses_transactions SET precision = 'month'");
    const edit = { ...expense, id, date: "2030-03-01" };
    await send("PATCH", { ...edit, version: 1 });
    expect((await page()).rows[0]).toMatchObject({ precision: "month" });
    await send("PATCH", { ...edit, version: 2, date: "2030-03-09" });
    expect((await page()).rows[0]).toMatchObject({ precision: "day" });
  });

  it("refuses to change what a connector wrote, and gives its source back", async () => {
    const { id } = await connectorRow("https://example.com/sheet");
    const readOnly = { status: 409, body: { error: { code: "read_only" } } };
    expect(await send("PATCH", { ...expense, id, version: 1 })).toMatchObject(readOnly);
    expect(await send("DELETE", { id, version: 1 })).toMatchObject(readOnly);
    expect((await page()).rows).toHaveLength(1);
  });

  it("lets a viewer read and not write", async () => {
    const id = await add();
    expect((await send("POST", expense, viewer)).status).toBe(403);
    expect((await send("PATCH", { ...expense, id, version: 1 }, viewer)).status).toBe(403);
    expect((await send("DELETE", { id, version: 1 }, viewer)).status).toBe(403);
  });
});
