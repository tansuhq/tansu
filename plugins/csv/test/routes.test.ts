import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import { sources } from "../src/schema.ts";
import { keeper, mapping, start } from "./helpers.ts";

const EXPENSES = "expenses.ingest@1";
const row = (externalId: string) => ({ externalId, date: "2030-01-03", amount: 100, category: "Food" });

async function app(on = true) {
  const { kept, provider } = keeper();
  const { harness, fetch } = await start(on ? { [EXPENSES]: provider } : {});
  const send = async (path: string, method: string, body: unknown) => {
    const response = await fetch(`/api/p/csv${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const get = async (path: string) => (await fetch(`/api/p/csv${path}`)).json() as Promise<Record<string, unknown>>;
  const add = async (name = "Bank", more = {}) =>
    send("/sources", "POST", { name, mapping, fileName: "a.csv", ...more });
  return { kept, harness, send, get, add };
}

describe("the setup", () => {
  it("offers only what a plugin of this instance keeps", async () => {
    expect(await (await app()).get("/setup")).toEqual({
      datasets: ["expenses"],
      numberLocale: "en-US",
      currency: "EUR",
      currencyExponent: 2,
    });
    expect(await (await app(false)).get("/setup")).toMatchObject({ datasets: [] });
  });
});

it("sends a row's link to the page with its import", async () => {
  const response = await (await app()).harness.request("/source?name=Bank");
  expect([response.status, response.headers.get("location")]).toEqual([302, "/p/csv/import"]);
});

describe("an import", () => {
  it("writes under its own name, counts its rows, and is continued by the next file", async () => {
    const { kept, send, get, add } = await app();
    const { id } = (await add(" Bank ")).body;
    expect((await send("/sources/rows", "POST", { id, rows: [row("a"), row("b")] })).body).toMatchObject({
      inserted: 2,
    });
    expect((await send("/sources", "POST", { id, mapping, fileName: "b.csv" })).body).toEqual({ id });
    expect((await send("/sources/rows", "POST", { id, rows: [row("b"), row("c")] })).body).toMatchObject({
      inserted: 1,
      unchanged: 1,
    });
    expect([...(kept.get("csv:Bank") ?? [])].length).toBe(3);
    expect(await get("/sources")).toEqual({
      rows: [{ id, name: "Bank", mapping, fileName: "b.csv", importedAt: "2030-01-15T09:30:00.000Z", rowCount: 3 }],
    });
  });

  it("is undone with all its rows, or left to the user", async () => {
    const { kept, send, get, add } = await app();
    const first = (await add("Bank")).body.id;
    const second = (await add("Card")).body.id;
    for (const id of [first, second]) await send("/sources/rows", "POST", { id, rows: [row("a")] });
    expect((await send("/sources", "DELETE", { id: first })).body).toEqual({ deleted: 1 });
    expect(kept.get("csv:Card")?.size).toBe(1);
    expect((await send("/sources/release", "POST", { id: second })).body).toEqual({ released: 1, dropped: 0 });
    expect(await get("/sources")).toEqual({ rows: [] });
    for (const [path, method] of [
      ["/sources", "DELETE"],
      ["/sources/release", "POST"],
    ] as const)
      expect((await send(path, method, { id: first })).status).toBe(404);
  });

  it("is refused with a reason the page can show", async () => {
    const { send, add } = await app();
    const { id } = (await add("Bank")).body;
    const income = {
      ...mapping,
      dataset: "income",
      fields: { month: { column: "a" }, source: { column: "b" }, amount: { column: "c" } },
    };
    for (const [more, field, key] of [
      [{ name: " " }, "name", "name"],
      [{ name: "x".repeat(101) }, "name", "name"],
      [{ name: "BANK" }, "name", "nameTaken"],
      [{ name: "B", mapping: { ...mapping, fields: {} } }, "mapping", "mapping"],
      [{ name: "B", mapping: income }, "dataset", "noPlugin"],
    ] as const) {
      expect(await add("Bank", more)).toMatchObject({
        status: 422,
        body: { error: { fields: { [field]: `csv:errors.${key}` } } },
      });
      expect(en.errors[key]).toBeTruthy();
    }
    expect((await send("/sources", "POST", { id: 99, mapping })).status).toBe(404);
    expect((await send("/sources/rows", "POST", { id: 99, rows: [] })).status).toBe(404);
    expect((await send("/sources/rows", "POST", { id, rows: [{}] })).status).toBe(400);
  });

  it("keeps its kind of data", async () => {
    const { provider } = keeper();
    const { fetch } = await start({ [EXPENSES]: provider, "income.ingest@1": provider });
    const post = async (body: object) =>
      (await fetch("/api/p/csv/sources", { method: "POST", body: JSON.stringify(body) })).json();
    const { id } = (await post({ name: "Bank", mapping })) as { id: number };
    const fields = { month: { column: "a" }, source: { column: "b" }, amount: { column: "c" } };
    expect(await post({ id, mapping: { ...mapping, dataset: "income", fields } })).toMatchObject({
      error: { fields: { dataset: "csv:errors.dataset" } },
    });
  });

  it("stays when its plugin is switched off, since its rows may still be there", async () => {
    const { harness, send, get } = await app(false);
    harness.sql.all(
      "INSERT INTO csv_sources (name, name_key, mapping, file_name, imported_at) VALUES ('Bank', 'bank', ?, '', '')",
      JSON.stringify(mapping),
    );
    for (const [path, method] of [
      ["/sources", "DELETE"],
      ["/sources/release", "POST"],
    ] as const)
      expect(await send(path, method, { id: 1 })).toMatchObject({
        status: 422,
        body: { error: { fields: { dataset: "csv:errors.noPlugin" } } },
      });
    expect((await get("/sources")).rows).toHaveLength(1);
  });
});

it("mirrors its table in Drizzle", async () => {
  const { harness } = await app();
  const { name, columns } = getTableConfig(sources);
  const sql = harness.sql.all(`PRAGMA table_info(${name})`) as Record<string, string | number | null>[];
  expect(sql.map((c) => [c.name, c.type, c.notnull === 1 || c.pk === 1, c.dflt_value !== null])).toEqual(
    columns.map((c) => [c.name, c.getSQLType().toUpperCase(), c.notNull || c.primary, c.default !== undefined]),
  );
});
