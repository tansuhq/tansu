import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import it_ from "../locales/it.json" with { type: "json" };
import { caller, start, viewer } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start();
});
afterEach(() => harness.close());

const { get, send, rows } = caller(() => harness);
const acme = { name: "Acme World", symbol: "ACME", exchange: "XETR", isin: "IE00TEST0018" };
const addInstrument = async (body: object = acme) => (await send("/instruments", "POST", body)).body.id as number;

/** The fields a write was refused for, each checked to have a text in both languages. */
const refused = async (path: string, body: object, method = "POST") => {
  const { status, body: answer } = await send(path, method, body);
  if (status < 300) return null;
  expect(status).toBe(422);
  const { fields } = answer.error as { fields: Record<string, string> };
  return Object.fromEntries(
    Object.entries(fields).map(([field, key]) => {
      const name = key.replace("investments:errors.", "") as keyof typeof en.errors;
      expect([en.errors[name], it_.errors[name]].every(Boolean), key).toBe(true);
      return [field, name];
    }),
  );
};

describe("the instruments", () => {
  it("are listed as they were given, in capitals, one without a name by its symbol", async () => {
    const id = await addInstrument({ ...acme, symbol: " acme ", exchange: "xetr" });
    const other = await addInstrument({ symbol: "zeta.b", name: null, exchange: null, isin: "" });
    expect(await rows("/instruments")).toEqual([
      { id, version: 1, ...acme },
      { id: other, version: 1, name: "ZETA.B", symbol: "ZETA.B", exchange: null, isin: null },
    ]);
    expect(await (await get("/instruments/options")).json()).toEqual([
      { value: id, label: "Acme World (ACME)" },
      { value: other, label: "ZETA.B" },
    ]);
  });

  it("name every wrong field at once, and a symbol the exchange already has", async () => {
    await addInstrument();
    const wrong = { name: "x".repeat(101), symbol: " ", exchange: "XETRA", isin: "IE00" };
    expect(await refused("/instruments", wrong)).toEqual({
      ...{ name: "name", symbol: "symbol", exchange: "exchange", isin: "isin" },
    });
    expect(await refused("/instruments", {})).toEqual({ symbol: "symbol" });
    expect(await refused("/instruments", { symbol: "acme", exchange: "XETR" })).toEqual({ symbol: "taken" });
    expect(await refused("/instruments", { symbol: "acme" })).toBeNull();
    expect(await refused("/instruments", { symbol: "acme" })).toEqual({ symbol: "taken" });
  });

  it("change and go only at the version the user saw, by an editor's hand", async () => {
    const id = await addInstrument();
    expect(await refused("/instruments", { ...acme, id, version: 1, symbol: "" }, "PATCH")).toEqual({
      symbol: "symbol",
    });
    expect(await send("/instruments", "PATCH", { ...acme, id, version: 1, name: "New" })).toEqual({
      status: 200,
      body: { id, version: 2 },
    });
    for (const method of ["PATCH", "DELETE"]) {
      expect((await send("/instruments", method, { ...acme, id: 99, version: 1 })).status).toBe(404);
      expect((await send("/instruments", method, { ...acme, id, version: 1 })).status).toBe(409);
      expect((await send("/instruments", method, { ...acme, id, version: 2 }, viewer)).status).toBe(403);
    }
    expect((await send("/instruments", "DELETE", { id, version: 2 })).status).toBe(200);
    expect(await rows("/instruments")).toEqual([]);
  });

  it("never vanish with their transactions or prices in silence", async () => {
    const id = await addInstrument();
    const other = await addInstrument({ symbol: "ZETA" });
    const buy = { date: "2030-01-10", kind: "buy", quantity: 1, amount: 100 };
    for (const instrumentId of [id, other]) await send("/transactions", "POST", { ...buy, instrumentId });
    for (const more of [{}, { withRecords: "yes" }])
      expect(await refused("/instruments", { id, version: 1, ...more }, "DELETE")).toEqual({
        withRecords: "inUse",
      });
    expect(await rows("/transactions")).toHaveLength(2);
    expect((await send("/instruments", "DELETE", { id, version: 1, withRecords: true })).status).toBe(200);
    expect(await rows("/transactions")).toMatchObject([{ instrumentId: other }]);

    const priced = await addInstrument({ symbol: "BETA" });
    await send("/prices", "POST", { instrumentId: priced, date: "2030-01-10", price: 1 });
    const target = { id: priced, version: 1 };
    expect(await refused("/instruments", target, "DELETE")).toEqual({ withRecords: "inUse" });
    expect((await send("/instruments", "DELETE", { ...target, withRecords: true })).status).toBe(200);
    expect(await rows("/prices")).toEqual([]);
  });
});

describe("the transactions", () => {
  const buy = { instrumentId: 1, date: "2030-01-10", kind: "buy", quantity: 10, amount: 100_000, fees: 500 };
  const sell = { ...buy, date: "2030-03-10", kind: "sell", quantity: 4 };
  const add = async (body: object) => {
    const { status, body: answer } = await send("/transactions", "POST", body);
    expect(status).toBe(201);
    return answer.id as number;
  };
  beforeEach(async () => {
    await addInstrument();
  });

  it("name every wrong field at once", async () => {
    const wrong = { instrumentId: 9, date: "2030-02-30", kind: "split", quantity: -1, amount: 0.5, fees: "x" };
    expect(await refused("/transactions", wrong)).toEqual({
      ...{ instrumentId: "instrument", date: "date", kind: "kind", quantity: "quantity", amount: "amount" },
      fees: "fees",
    });
    expect(await refused("/transactions", { ...buy, date: "2030-06-16" })).toEqual({ date: "dateAhead" });
    expect(await refused("/transactions", { ...buy, date: "2030-06-15" })).toBeNull();
    for (const quantity of [0, null, "3", 1e13])
      expect(await refused("/transactions", { ...buy, quantity })).toEqual({ quantity: "quantity" });
  });

  it("have units when something is traded, and none for a dividend or a fee", async () => {
    for (const kind of ["dividend", "fee"]) {
      expect(await refused("/transactions", { ...buy, kind })).toEqual({ quantity: "noUnits" });
      await add({ ...buy, kind, quantity: null, fees: null });
    }
    expect(await rows("/transactions")).toMatchObject([
      { kind: "fee", quantity: 0, fees: 0 },
      { kind: "dividend", quantity: 0, fees: 0 },
    ]);
    // Units for nothing: a split.
    await add({ ...buy, amount: 0 });
  });

  it("never sell more than was held on the day", async () => {
    await add(buy);
    expect(await refused("/transactions", { ...sell, quantity: 11 })).toEqual({ quantity: "oversold" });
    expect(await refused("/transactions", { ...sell, date: "2030-01-09" })).toEqual({ quantity: "oversold" });
    // The same day, whatever was entered first.
    const all = await add({ ...sell, date: "2030-01-10", quantity: 10 });
    expect(await refused("/transactions", { ...sell, quantity: 1 })).toEqual({ quantity: "oversold" });
    await send("/transactions", "DELETE", { id: all, version: 1 });

    await add({ ...sell, quantity: 7 });
    // Covered on its day, but the later sale would then lack units.
    expect(await refused("/transactions", { ...sell, date: "2030-02-01" })).toEqual({ quantity: "oversold" });
    const three = await add({ ...sell, date: "2030-02-01", quantity: 3 });
    const change = { ...sell, id: three, version: 1, date: "2030-02-01" };
    expect(await refused("/transactions", { ...change, quantity: 4 }, "PATCH")).toEqual({ quantity: "oversold" });
    // Its own units are free again when it changes.
    expect(await refused("/transactions", { ...change, quantity: 2 }, "PATCH")).toBeNull();
  });

  it("let a purchase be put right after a sale, and count another instrument's units apart", async () => {
    const id = await add(buy);
    await add({ ...sell, quantity: 10 });
    const other = await addInstrument({ symbol: "ZETA" });
    expect(await refused("/transactions", { ...sell, instrumentId: other })).toEqual({ quantity: "oversold" });
    expect((await send("/transactions", "DELETE", { id, version: 1 })).status).toBe(200);
    // What is already missing is no reason to refuse a sale that is covered.
    await add({ ...buy, date: "2030-04-01" });
    await add({ ...sell, date: "2030-04-02" });
  });

  it("are listed a page at a time, filtered by months and instrument", async () => {
    const zeta = await addInstrument({ symbol: "ZETA" });
    const first = await add(buy);
    const second = await add({ ...buy, date: "2030-02-28", amount: 5, instrumentId: zeta });
    const third = await add(sell);
    const ids = async (query: Record<string, string | number>) => (await rows("/transactions", query)).map((r) => r.id);
    expect(await ids({})).toEqual([third, second, first]);
    expect(await ids({ sort: "amount", direction: "asc" })).toEqual([second, first, third]);
    expect(await ids({ sort: "instrument", direction: "desc" })).toEqual([second, third, first]);
    expect(await ids({ from: "2030-02", to: "2030-02", instrumentId: "" })).toEqual([second]);
    expect(await ids({ instrumentId: 1 })).toEqual([third, first]);
    const page = async (cursor?: string) =>
      (await (await get("/transactions", { limit: 2, ...(cursor ? { cursor } : {}) })).json()) as {
        rows: { id: number }[];
        nextCursor: string | null;
      };
    const start = await page();
    expect(start.rows.map(({ id }) => id)).toEqual([third, second]);
    expect(await page(start.nextCursor as string)).toMatchObject({ rows: [{ id: first }], nextCursor: null });
    expect((await rows("/transactions", { instrumentId: zeta }))[0]).toEqual({
      ...{ ...buy, id: second, version: 1, date: "2030-02-28", amount: 5, instrumentId: zeta, instrument: "ZETA" },
    });
    for (const query of [{ from: "2030-13" }, { to: "x" }, { instrumentId: "x" }, { sort: "kind" }])
      expect((await get("/transactions", query as Record<string, string>)).status, JSON.stringify(query)).toBe(400);
  });

  it("change and go only at the version the user saw, by an editor's hand", async () => {
    const id = await add(buy);
    expect((await send("/transactions", "PATCH", { ...buy, id, version: 1, amount: 1 })).body).toEqual({
      ...{ id, version: 2 },
    });
    expect(await refused("/transactions", { ...buy, id, version: 2, amount: -1 }, "PATCH")).toEqual({
      amount: "amount",
    });
    for (const method of ["PATCH", "DELETE"]) {
      expect((await send("/transactions", method, { ...buy, id, version: 1 })).status).toBe(409);
      expect((await send("/transactions", method, { ...buy, id: 99, version: 1 })).status).toBe(404);
      expect((await send("/transactions", method, { ...buy, id, version: 2 }, viewer)).status).toBe(403);
    }
    expect((await send("/transactions", "DELETE", { id, version: 2 })).status).toBe(200);
    expect(await rows("/transactions")).toEqual([]);
  });

  it("are read-only when a connector wrote them", async () => {
    harness.sql.all(
      `INSERT INTO investments_transactions (instrument_id, date, kind, quantity, amount, connector, external_id)
       VALUES (1, '2030-01-10', 'buy', 1, 100, 'csv:broker', 'x-1')`,
    );
    const [row] = await rows("/transactions");
    expect(row?.sourceUrl).toBe("csv:broker");
    for (const method of ["PATCH", "DELETE"])
      expect((await send("/transactions", method, { ...buy, id: row?.id, version: 1 })).status).toBe(409);
  });
});

describe("the prices by hand", () => {
  const price = { instrumentId: 1, date: "2030-05-31", price: 101.2345 };
  beforeEach(async () => {
    await addInstrument();
    await addInstrument({ symbol: "ZETA" });
  });

  it("name every wrong field at once, and a day that has one", async () => {
    expect(await refused("/prices", { instrumentId: 9, date: "2030-02-30", price: 0 })).toEqual({
      ...{ instrumentId: "instrument", date: "date", price: "price" },
    });
    for (const wrong of [-1, "3", null, 1e13])
      expect(await refused("/prices", { ...price, price: wrong })).toEqual({ price: "price" });
    expect(await refused("/prices", { ...price, date: "2030-06-16" })).toEqual({ date: "dateAhead" });
    expect(await refused("/prices", price)).toBeNull();
    expect(await refused("/prices", { ...price, price: 5 })).toEqual({ date: "dateTaken" });
    expect(await refused("/prices", { ...price, instrumentId: 2 })).toBeNull();
    expect(await refused("/prices", { ...price, date: "2030-06-15" })).toBeNull();
  });

  it("are listed a page at a time, filtered by months and instrument", async () => {
    for (const date of ["2030-04-30", "2030-06-01", "2030-05-31"]) await send("/prices", "POST", { ...price, date });
    await send("/prices", "POST", { ...price, instrumentId: 2, price: 7 });
    const listed = async (query: Record<string, string | number>) =>
      (await rows("/prices", query)).map((row) => `${row.instrument} ${row.date}`);
    const all = ["ZETA 2030-05-31", "Acme World 2030-05-31", "Acme World 2030-04-30"];
    expect(await listed({})).toEqual(["Acme World 2030-06-01", ...all]);
    expect(await listed({ to: "2030-05", sort: "instrument" })).toEqual(all);
    expect(await listed({ from: "2030-05", instrumentId: 2 })).toEqual(["ZETA 2030-05-31"]);
    const first = (await (await get("/prices", { limit: 3 })).json()) as { rows: unknown[]; nextCursor: string };
    expect(first.rows).toHaveLength(3);
    expect(await rows("/prices", { limit: 3, cursor: first.nextCursor })).toEqual([
      { id: 1, version: 1, ...price, date: "2030-04-30", instrument: "Acme World" },
    ]);
    for (const query of [{ from: "x" }, { sort: "price" }])
      expect((await get("/prices", query as Record<string, string>)).status).toBe(400);
  });

  it("change and go only at the version the user saw, by an editor's hand", async () => {
    await send("/prices", "POST", price);
    await send("/prices", "POST", { ...price, date: "2030-05-30" });
    const change = { ...price, id: 1, version: 1 };
    expect(await refused("/prices", { ...change, date: "2030-05-30" }, "PATCH")).toEqual({ date: "dateTaken" });
    expect((await send("/prices", "PATCH", { ...change, price: 99 })).body).toEqual({ id: 1, version: 2 });
    for (const method of ["PATCH", "DELETE"]) {
      expect((await send("/prices", method, change)).status).toBe(409);
      expect((await send("/prices", method, { ...change, id: 99 })).status).toBe(404);
      expect((await send("/prices", method, { ...change, version: 2 }, viewer)).status).toBe(403);
    }
    expect((await send("/prices", "DELETE", { id: 1, version: 2 })).status).toBe(200);
    expect(await rows("/prices")).toHaveLength(1);
  });
});
