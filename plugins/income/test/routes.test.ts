import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;
const editor = { id: 2, role: "editor" } as const;
const viewer = { id: 3, role: "viewer" } as const;
type Row = { id: number; version: number } & Record<string, unknown>;
type Page = { rows: Row[]; nextCursor: string | null };

let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
});
afterEach(() => harness.close());

const get = (path: string, query: Record<string, string | number> = {}) =>
  harness.request(`${path}?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`, {
    user: viewer,
  });
const page = async (query?: Record<string, string | number>) => (await (await get("/entries", query)).json()) as Page;
const sourceRows = async () => ((await (await get("/sources")).json()) as Page).rows;
const send = async (path: string, method: string, body: unknown, user: typeof editor | typeof viewer = editor) => {
  const response = await harness.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    user,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};
const addSource = async (name: string, kind = "work") =>
  (await send("/sources", "POST", { name, kind })).body.id as number;
const addEntry = async (sourceId: number, month = "2030-01", amount = 150_000) =>
  (await send("/entries", "POST", { sourceId, month, amount })).body.id as number;
/** An entry as ingestion writes it. */
const connectorEntry = async (sourceId: number) => {
  harness.sql.all(
    "INSERT INTO income_entries (month, amount, source_id, connector, external_id) VALUES ('2030-02', 900, ?, 'csv:bank', 'x-1')",
    sourceId,
  );
  return (await page()).rows.find((row) => row.sourceUrl === "csv:bank") as Row;
};
const changed = (months?: string[]) => [{ contractId: "monthly-income@1", ...(months ? { months } : {}) }];

describe("the sources", () => {
  it("are listed with their entries, and offered to a select", async () => {
    const job = await addSource("  Day job ");
    const flat = await addSource("Flat", "property");
    await addEntry(job);
    await addEntry(job);
    expect(await sourceRows()).toEqual([
      { id: job, name: "Day job", kind: "work", version: 1, entries: 2 },
      { id: flat, name: "Flat", kind: "property", version: 1, entries: 0 },
    ]);
    expect(await (await get("/sources/options")).json()).toEqual([
      { value: job, label: "Day job" },
      { value: flat, label: "Flat" },
    ]);
  });

  it("refuse a missing or taken name and an unknown kind, each with a text", async () => {
    const id = await addSource("Day job");
    for (const [body, field, message] of [
      [{ name: " ", kind: "work" }, "name", "sourceName"],
      [{ name: "x".repeat(101), kind: "work" }, "name", "sourceName"],
      [{ kind: "work" }, "name", "sourceName"],
      [{ name: "DAY JOB", kind: "work" }, "name", "sourceTaken"],
      [{ name: "Flat", kind: "salary" }, "kind", "kind"],
    ] as const) {
      const { status, body: answer } = await send("/sources", "POST", body);
      expect(status).toBe(422);
      expect(answer).toMatchObject({ error: { fields: { [field]: `income:errors.${message}` } } });
      expect(en.errors[message]).toBeTruthy();
    }
    // Its own name in another case is not taken.
    expect(await send("/sources", "PATCH", { id, version: 1, name: "DAY JOB", kind: "pension" })).toEqual({
      status: 200,
      body: { id, version: 2 },
    });
    expect((await send("/sources", "PATCH", { id, version: 2, name: "", kind: "work" })).status).toBe(422);
    expect((await sourceRows())[0]).toMatchObject({ name: "DAY JOB", kind: "pension" });
  });

  it("never vanish with their entries in silence", async () => {
    const job = await addSource("Day job");
    const other = await addSource("Side job");
    await addEntry(job);
    const remove = (more: object) => send("/sources", "DELETE", { id: job, version: 1, ...more });
    expect(await remove({})).toMatchObject({
      status: 422,
      body: { error: { fields: { moveTo: "income:errors.sourceInUse" } } },
    });
    for (const moveTo of [job, 99, "x"])
      expect(await remove({ moveTo })).toMatchObject({
        status: 422,
        body: { error: { fields: { moveTo: "income:errors.sourceTarget" } } },
      });
    expect(await sourceRows()).toHaveLength(2);
    expect((await remove({ moveTo: other })).status).toBe(200);
    expect(await sourceRows()).toMatchObject([{ id: other, entries: 1 }]);
    // One without entries needs nothing.
    const empty = await addSource("Empty");
    expect((await send("/sources", "DELETE", { id: empty, version: 1 })).status).toBe(200);
  });

  it("refuse a write on a row that is gone or has changed", async () => {
    const id = await addSource("Day job");
    const values = { name: "Job", kind: "work" };
    for (const method of ["PATCH", "DELETE"]) {
      expect((await send("/sources", method, { ...values, id: 99, version: 1 })).status).toBe(404);
      expect((await send("/sources", method, { ...values, id, version: 9 })).status).toBe(409);
      expect((await send("/sources", method, values)).status).toBe(400);
    }
  });
});

describe("the entries", () => {
  it("keep two of one source and month, and add them up", async () => {
    const id = await addSource("Day job");
    const [pay, bonus] = [await addEntry(id), await addEntry(id, "2030-01", 33_333)];
    const row = { version: 1, month: "2030-01", sourceId: id, source: "Day job" };
    expect(await page()).toEqual({
      rows: [
        { ...row, id: bonus, amount: 33_333 },
        { ...row, id: pay, amount: 150_000 },
      ],
      nextCursor: null,
    });
    const monthly = harness.provided("monthly-income@1") as unknown as {
      series(range: object): Promise<{ total: number }[]>;
    };
    expect(await monthly.series({ from: "2030-01", to: "2030-01" })).toMatchObject([{ total: 183_333 }]);
  });

  it("visit every row once with any sort, even with ties", async () => {
    const ids = [await addSource("b"), await addSource("A"), await addSource("c")] as const;
    for (let i = 0; i < 17; i++) await addEntry(ids[i % 3] as number, `2030-0${(i % 5) + 1}`, (i % 4) * 100 - 100);
    const all = (await page()).rows.map((row) => row.id).sort((a, b) => a - b);
    expect(all).toHaveLength(17);
    for (const sort of ["month", "amount", "source"])
      for (const direction of ["asc", "desc"]) {
        const rows: Row[] = [];
        let cursor: string | null = "";
        while (cursor !== null) {
          const next: Page = await page({ sort, direction, limit: 4, cursor });
          rows.push(...next.rows);
          cursor = next.nextCursor;
        }
        expect(
          rows.map((row) => row.id).sort((a, b) => a - b),
          `${sort} ${direction}`,
        ).toEqual(all);
        const values = rows.map((row) => (sort === "amount" ? Number(row.amount) : String(row[sort]).toLowerCase()));
        const ordered = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        expect(values, `${sort} ${direction}`).toEqual(direction === "asc" ? ordered : ordered.reverse());
      }
  });

  it("are filtered by months and source, and refuse a query they cannot read", async () => {
    const [job, flat] = [await addSource("Day job"), await addSource("Flat", "property")];
    for (const month of ["2030-01", "2030-02", "2030-03"]) await addEntry(job, month);
    await addEntry(flat, "2030-02");
    const months = async (query: Record<string, string | number>) => (await page(query)).rows.map((row) => row.month);
    expect(await months({ from: "2030-02", to: "2030-02" })).toEqual(["2030-02", "2030-02"]);
    expect(await months({ sourceId: job, from: "2030-02", to: "" })).toEqual(["2030-03", "2030-02"]);
    for (const query of [
      { from: "2030-13" },
      { to: "2030-01-01" },
      { sourceId: "x" },
      { sort: "id" },
      { direction: "up" },
      { limit: 501 },
      { cursor: "nope" },
      { cursor: "[1]" },
      { cursor: '["2030-01",1]', sort: "amount" },
    ] as Record<string, string | number>[])
      expect((await get("/entries", query)).status, JSON.stringify(query)).toBe(400);
  });

  it("name every wrong field at once, each with a text", async () => {
    const { status, body } = await send("/entries", "POST", { month: "2030-13", amount: 1.5, sourceId: 9 });
    expect(status).toBe(422);
    expect(body.error).toMatchObject({
      fields: { month: "income:errors.month", amount: "income:errors.amount", sourceId: "income:errors.source" },
    });
  });

  it("change and go only at the version the user saw, by an editor's hand", async () => {
    const source = await addSource("Day job");
    const id = await addEntry(source);
    const values = { month: "2030-02", amount: 1, sourceId: source };
    expect(await send("/entries", "PATCH", { ...values, id, version: 1 })).toEqual({
      status: 200,
      body: { id, version: 2 },
    });
    expect((await send("/entries", "PATCH", { ...values, id, version: 2, amount: "1" })).status).toBe(422);
    for (const method of ["PATCH", "DELETE"]) {
      expect((await send("/entries", method, { ...values, id, version: 1 })).status).toBe(409);
      expect((await send("/entries", method, { ...values, id: 99, version: 1 })).status).toBe(404);
      expect((await send("/entries", method, { ...values, id, version: 2 }, viewer)).status).toBe(403);
    }
    expect((await send("/entries", "DELETE", { id, version: 2 })).status).toBe(200);
    expect((await page()).rows).toEqual([]);
  });

  it("are read-only when a connector wrote them", async () => {
    const source = await addSource("Day job");
    const { id, version } = await connectorEntry(source);
    const values = { month: "2030-02", amount: 1, sourceId: source, id, version };
    for (const method of ["PATCH", "DELETE"]) expect((await send("/entries", method, values)).status).toBe(409);
  });
});

it("a write announces the months it touched, or none when it is a source's", async () => {
  const told = async (path: string, method: string, body: unknown) => {
    harness.emitted.length = 0;
    const { id } = (await send(path, method, body)).body;
    return { id: id as number, events: [...harness.emitted] };
  };
  const source = await told("/sources", "POST", { name: "Day job", kind: "work" });
  expect(source.events).toEqual(changed());
  const values = { sourceId: source.id, month: "2030-01", amount: 5 };
  const { id, events } = await told("/entries", "POST", values);
  expect(events).toEqual(changed(["2030-01"]));
  const moved = await told("/entries", "PATCH", { ...values, id, version: 1, month: "2029-12" });
  expect(moved.events).toEqual(changed(["2029-12", "2030-01"]));
  expect((await told("/entries", "DELETE", { id, version: 2 })).events).toEqual(changed(["2029-12"]));
  expect((await told("/sources", "PATCH", { id: source.id, version: 1, name: "Job", kind: "other" })).events).toEqual(
    changed(),
  );
  expect((await told("/entries", "POST", { ...values, amount: "x" })).events).toEqual([]);
  expect((await told("/sources", "DELETE", { id: source.id, version: 2 })).events).toEqual(changed());
});
