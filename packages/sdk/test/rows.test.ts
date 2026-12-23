import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  chunks,
  type FormBody,
  invalid,
  invalidInput,
  isId,
  nameKey,
  type Refusal,
  type RouteEnv,
  readBody,
  readCursor,
  readPageQuery,
  refuse,
  versioned,
  writeCursor,
  writeRoutes,
} from "../src/index.ts";

describe("a form's body", () => {
  const read = async (body: string): Promise<FormBody> => {
    const app = new Hono<RouteEnv>().post("/", async (c) => c.json((await readBody(c)) as never));
    return (await (await app.request("/", { method: "POST", body })).json()) as FormBody;
  };

  it("is a JSON object, or empty", async () => {
    expect(await read('{"a":1}')).toEqual({ a: 1 });
    for (const other of ["[1]", "null", '"a"', "{"]) expect(await read(other), other).toEqual({});
  });

  it("names a row by a positive id and version", () => {
    expect(versioned({ id: 3, version: 1, amount: 5 })).toEqual({ id: 3, version: 1 });
    for (const body of [{ id: 3 }, { id: "3", version: 1 }, { id: 0, version: 1 }, { id: 1.5, version: 1 }])
      expect(versioned(body), JSON.stringify(body)).toBeNull();
    expect(isId(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
  });
});

describe("refuse", () => {
  const answer = async (refusal: Refusal) => {
    const response = await new Hono<RouteEnv>().get("/", (c) => refuse(c, refusal)).request("/");
    return [response.status, ((await response.json()) as { error: object }).error];
  };

  it("answers in the shapes the shell's forms read", async () => {
    expect(await answer(invalid("name", "ledger:errors.name"))).toEqual([
      422,
      { code: "validation", message: expect.any(String), fields: { name: "ledger:errors.name" } },
    ]);
    expect(await answer({ refused: "stale" })).toMatchObject([409, { code: "stale_version" }]);
    expect(await answer({ refused: "read_only" })).toMatchObject([409, { code: "read_only" }]);
    expect(await answer({ refused: "missing" })).toMatchObject([404, { code: "not_found" }]);
  });

  it("has a 400 for a request no form sends", async () => {
    const response = await new Hono<RouteEnv>().get("/", (c) => invalidInput(c, "no id")).request("/");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { code: "invalid_input", message: "no id" } });
  });
});

describe("writeRoutes", () => {
  const app = new Hono<RouteEnv>();
  const seen: unknown[] = [];
  writeRoutes(app, "/jars", {
    add: async (body) => (body.name ? { id: 1 } : invalid("name", "ledger:errors.name")),
    change: async (row, body) => {
      seen.push([row, body]);
      return { ...row, version: row.version + 1 };
    },
    remove: async ({ id, version }, body) => {
      seen.push(body.why);
      return version === 1 ? { id } : { refused: "stale" };
    },
  });
  const send = async (method: string, body: object) => {
    const response = await app.request("/jars", { method, body: JSON.stringify(body) });
    return [response.status, await response.json()];
  };

  it("hands a store the body and the row it names, and answers what comes back", async () => {
    expect(await send("POST", { name: "Jam" })).toEqual([201, { id: 1 }]);
    expect(await send("POST", {})).toMatchObject([422, { error: { fields: { name: "ledger:errors.name" } } }]);
    const body = { id: 4, version: 2, name: "Tea" };
    expect(await send("PATCH", body)).toEqual([200, { id: 4, version: 3 }]);
    expect(await send("DELETE", { id: 4, version: 1, why: "empty" })).toEqual([200, { id: 4 }]);
    expect((await send("DELETE", { id: 4, version: 2 }))[0]).toBe(409);
    expect(seen).toEqual([[{ id: 4, version: 2 }, body], "empty", undefined]);
  });

  it("refuses a change or a removal that names no row", async () => {
    for (const method of ["PATCH", "DELETE"]) expect((await send(method, { id: 4 }))[0]).toBe(400);
  });
});

describe("nameKey", () => {
  it("folds outer spaces, case and how accents are encoded", () => {
    expect(nameKey("  Caffe\u0300 ")).toBe(nameKey("CAFF\u00c8"));
    expect(nameKey("a b")).not.toBe(nameKey("ab"));
  });
});

describe("chunks", () => {
  it("splits into 500 rows at most and loses none", () => {
    const rows = Array.from({ length: 1001 }, (_, i) => i);
    expect([...chunks(rows)].map((chunk) => chunk.length)).toEqual([500, 500, 1]);
    expect([...chunks(rows)].flat()).toEqual(rows);
    expect([...chunks([])]).toEqual([]);
  });
});

describe("a page's query", () => {
  const sorts = { date: "text", amount: "integer" } as const;

  it("has defaults, for parameters left empty too", () => {
    const start = { sort: "date", direction: "desc", limit: 50, after: null };
    expect(readPageQuery({}, sorts, "date")).toEqual(start);
    expect(readPageQuery({ sort: "", direction: "", limit: "", cursor: "" }, sorts, "date")).toEqual(start);
  });

  it("reads back the cursor a page gave for the same sort", () => {
    const query = { sort: "amount", direction: "asc", limit: "500", cursor: writeCursor(-5, 7) };
    expect(readPageQuery(query, sorts, "date")).toEqual({
      sort: "amount",
      direction: "asc",
      limit: 500,
      after: [-5, 7],
    });
    expect(readCursor(writeCursor("2030-01-02", 7), "text")).toEqual(["2030-01-02", 7]);
  });

  it("says what is wrong with it", () => {
    for (const [query, word] of [
      [{ sort: "toString" }, "sort"],
      [{ direction: "up" }, "direction"],
      [{ limit: "0" }, "limit"],
      [{ limit: "501" }, "limit"],
      [{ cursor: writeCursor(5, 7) }, "cursor"],
      [{ sort: "amount", cursor: writeCursor("5", 7) }, "cursor"],
      [{ cursor: "{" }, "cursor"],
      [{ cursor: '["a"]' }, "cursor"],
      [{ cursor: '["a",0]' }, "cursor"],
    ] as const)
      expect(readPageQuery(query, sorts, "date"), JSON.stringify(query)).toMatch(new RegExp(`^${word}`));
  });
});
