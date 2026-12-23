import type { Harness } from "@tansuhq/sdk/testing";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Cached, priceCache } from "../src/cache.ts";
import { closes, instruments } from "../src/schema.ts";
import { chartOf, client, down, type FakeYahoo, fakeYahoo, history, json, start } from "./helpers.ts";

const milan = { symbol: "TNSW", exchange: "XMIL" };
const HOUR = 60 * 60 * 1000;

let yahoo: FakeYahoo;
let harness: Harness;
beforeEach(async () => {
  yahoo = fakeYahoo({
    "TNSW.MI": {
      currency: "EUR",
      closes: [
        ["2030-06-28", 100],
        ["2030-07-05", 102],
        ["2030-07-12", 104],
      ],
    },
  });
  harness = await start(yahoo);
});
afterEach(() => harness.close());

describe("switched off, as it is installed", () => {
  it("asks Yahoo nothing and knows nothing", async () => {
    const off = await start(yahoo, { config: {} });
    expect(await history(off, milan)).toBeNull();
    expect(await client(off).latest({ instrument: milan })).toBeNull();
    expect(yahoo.asked).toEqual([]);
    expect(off.sql.all("SELECT * FROM yahoo_prices_instruments")).toEqual([]);
    off.close();
  });

  it("still answers what it had, after an admin turns it off", async () => {
    const before = await history(harness, milan);
    await harness.dispatch("config.changed", { config: { enabled: false } });
    expect(await history(harness, milan)).toEqual(before);
    expect(yahoo.asked).toHaveLength(1);
  });

  it("does not ask again about a symbol that failed before", async () => {
    yahoo.instead = down;
    await expect(
      client(harness).history({ instrument: milan, from: "2030-01-01", to: "2030-12-31" }),
    ).rejects.toThrow();
    await harness.dispatch("config.changed", { config: { enabled: false } });
    harness.clock.advance(2 * HOUR);
    expect(await history(harness, milan)).toBeNull();
    expect(yahoo.asked).toHaveLength(1);
  });
});

describe("the cache", () => {
  it("asks Yahoo once for an instrument, also when several blocks ask together", async () => {
    const all = await Promise.all([history(harness, milan), history(harness, milan), history(harness, milan)]);
    expect(all).toEqual(Array(3).fill(["2030-06-28 100", "2030-07-05 102", "2030-07-12 104"]));
    await history(harness, milan);
    expect(yahoo.symbols()).toEqual(["TNSW.MI"]);
    expect(harness.emitted).toEqual([{ contractId: "price-history@1", months: ["2030-06", "2030-07"] }]);
  });

  it("says when the prices are from", async () => {
    const answer = await client(harness).history({ instrument: milan, from: "2030-07-01", to: "2030-07-31" });
    expect(answer?.result).toMatchObject({ currency: "EUR", asOf: "2030-07-15T20:00:00.000Z" });
  });

  it("knows no price of an unknown symbol, and asks again an hour later", async () => {
    const unknown = { symbol: "TNSX" };
    expect(await history(harness, unknown)).toBeNull();
    expect(await history(harness, unknown)).toBeNull();
    expect(yahoo.asked).toHaveLength(1);
    harness.clock.advance(HOUR);
    yahoo.quotes.TNSX = { currency: "USD", closes: [["2030-07-12", 9]] };
    expect(await history(harness, unknown)).toEqual(["2030-07-12 9"]);
  });

  it("asks nothing about an exchange Yahoo does not quote", async () => {
    expect(await history(harness, { symbol: "TNSW", exchange: "XXXX" })).toBeNull();
    expect(yahoo.asked).toEqual([]);
  });

  it.each([
    ["the network fails", down],
    ["the answer is malformed", () => json({ chart: "?" })],
    ["the answer is not JSON", () => new Response("<html>")],
    ["Yahoo refuses", () => json({}, 429)],
  ])("rejects when it knows nothing yet and %s, and waits before it asks again", async (_, instead) => {
    yahoo.instead = instead;
    await expect(history(harness, milan)).rejects.toThrow();
    await expect(history(harness, milan)).rejects.toThrow();
    expect(yahoo.asked).toHaveLength(1);
    yahoo.instead = undefined;
    harness.clock.advance(HOUR);
    expect(await history(harness, milan)).toHaveLength(3);
    expect(harness.logs).toContainEqual(
      expect.objectContaining({ message: "Yahoo did not answer", symbol: "TNSW.MI" }),
    );
  });
});

describe("an update (rule 28)", () => {
  /** Fetches again what the first question put in the cache; answers the months that changed. */
  const update = async () => {
    const heard: string[][] = [];
    const cache = priceCache(harness.api, (months) => heard.push(months));
    const [row] = await cache.list();
    const outcome = await cache.update(row as Cached);
    expect(heard).toEqual(outcome.months.length > 0 ? [outcome.months] : []);
    return outcome;
  };
  const askedFrom = () =>
    yahoo.asked.map(({ url }) => new Date(Number(url.searchParams.get("period1")) * 1000).toISOString().slice(0, 10));
  const quote = () => yahoo.quotes["TNSW.MI"] as NonNullable<FakeYahoo["quotes"][string]>;

  beforeEach(async () => {
    await history(harness, milan);
    harness.clock.set("2030-07-16T20:00:00Z");
  });

  it("asks again for the last seven days, and takes a revised close", async () => {
    quote().closes = [
      ["2030-06-28", 100.5],
      ["2030-07-05", 101],
      ["2030-07-12", 105],
      ["2030-07-15", 106],
    ];
    expect(await update()).toEqual({ months: ["2030-07"], problem: null, tooMany: false });
    expect(askedFrom()).toEqual(["1970-01-01", "2030-07-05"]);
    expect(await history(harness, milan)).toEqual([
      "2030-06-28 100",
      "2030-07-05 101",
      "2030-07-12 105",
      "2030-07-15 106",
    ]);
  });

  it("says nothing changed when nothing did", async () => {
    expect(await update()).toEqual({ months: [], problem: null, tooMany: false });
    const answer = await client(harness).history({ instrument: milan, from: "2030-07-01", to: "2030-07-31" });
    expect(answer?.result.asOf).toBe("2030-07-16T20:00:00.000Z");
  });

  it.each([
    ["the source fails", down, "failed", false],
    ["Yahoo wants a pause", () => json({}, 429), "failed", true],
    ["Yahoo no longer knows the symbol", () => json({}, 404), "unknown", false],
  ] as const)("keeps what it knew when %s", async (_, instead, problem, tooMany) => {
    const before = await history(harness, milan);
    yahoo.instead = instead;
    expect(await update()).toEqual({ months: [], problem, tooMany });
    expect(await history(harness, milan)).toEqual(before);
    expect((await client(harness).latest({ instrument: milan }))?.result.close).toBe(104);
  });

  it("takes the whole history again after a split, which restates it", async () => {
    quote().closes = [
      ["2030-07-05", 51],
      ["2030-07-12", 52],
      ["2030-07-15", 53],
    ];
    expect((await update()).months).toEqual(["2030-06", "2030-07"]);
    expect(askedFrom()).toEqual(["1970-01-01", "2030-07-05", "1970-01-01"]);
    expect(await history(harness, milan)).toEqual(["2030-07-05 51", "2030-07-12 52", "2030-07-15 53"]);
  });

  it("does not take a jump of the last close for a split: the exchange was open", async () => {
    quote().closes[2] = ["2030-07-12", 90];
    await update();
    expect(yahoo.asked).toHaveLength(2);
    expect(await history(harness, milan)).toEqual(["2030-06-28 100", "2030-07-05 102", "2030-07-12 90"]);
  });

  it("keeps the old history when the restated one comes back empty", async () => {
    quote().closes[1] = ["2030-07-05", 51];
    let calls = 0;
    yahoo.instead = () => (++calls === 2 ? json(chartOf({ currency: "EUR", closes: [] })) : undefined);
    expect((await update()).problem).toBe("failed");
    expect(await history(harness, milan)).toHaveLength(3);
  });

  it("tells about every month when the currency changed", async () => {
    quote().currency = "USD";
    expect((await update()).months).toEqual(["2030-06", "2030-07"]);
    expect((await client(harness).latest({ instrument: milan }))?.result.currency).toBe("USD");
  });

  it("notes the day a plugin last asked", async () => {
    await history(harness, milan);
    expect(harness.sql.all("SELECT asked_on FROM yahoo_prices_instruments")).toEqual([{ asked_on: "2030-07-16" }]);
  });
});

describe("the tables", () => {
  it.each([instruments, closes])("are mirrored by the Drizzle definitions (%#)", (table) => {
    const { name, columns, foreignKeys } = getTableConfig(table);
    const sql = harness.sql.all(`PRAGMA table_info(${name})`) as {
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }[];
    expect(sql.map((c) => [c.name, c.type, c.notnull === 1 || c.pk === 1])).toEqual(
      columns.map((c) => [c.name, c.getSQLType().toUpperCase(), c.notNull || c.primary]),
    );
    expect(harness.sql.all(`PRAGMA foreign_key_list(${name})`)).toHaveLength(foreignKeys.length);
    for (const key of foreignKeys)
      expect(getTableConfig(key.reference().foreignTable).name).toBe("yahoo_prices_instruments");
  });
});
