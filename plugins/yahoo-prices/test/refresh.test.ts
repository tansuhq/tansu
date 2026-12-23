import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { client, down, type FakeYahoo, fakeYahoo, history, json, start } from "./helpers.ts";

const SYMBOLS = ["TNSA", "TNSB", "TNSC", "TNSD", "TNSE"];
const viewer = { id: 3, role: "viewer" } as const;

let yahoo: FakeYahoo;
let harness: Harness;
beforeEach(async () => {
  yahoo = fakeYahoo(
    Object.fromEntries(SYMBOLS.map((name) => [name, { currency: "EUR", closes: [["2030-07-12", 10]] }])),
  );
  harness = await start(yahoo);
  for (const symbol of SYMBOLS) await history(harness, { symbol });
  harness.clock.set("2030-07-16T21:30:00Z");
  yahoo.asked.length = 0;
  harness.emitted.length = 0;
  for (const quote of Object.values(yahoo.quotes)) quote.closes.push(["2030-07-16", 11]);
});
afterEach(() => harness.close());

const refresh = async (body: unknown = { which: "all" }, user?: typeof viewer) => {
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const response = await harness.request("/refresh", user ? { ...init, user } : init);
  return { status: response.status, body: await response.json() };
};
const refused = (key: string) => ({
  status: 422,
  body: { error: expect.objectContaining({ fields: { which: `yahoo-prices:errors.${key}` } }) },
});
type Row = { symbol: string; status: string } & Record<string, unknown>;
const cached = async () =>
  ((await (await harness.request("/cached", { user: viewer })).json()) as { rows: Row[] }).rows;
const latest = async (symbol: string) => (await client(harness).latest({ instrument: { symbol } }))?.result.close;

describe("the daily refresh", () => {
  it("runs every day, and tells consumers once which months changed", async () => {
    expect(harness.schedules.map(({ name, cadence }) => ({ name, cadence }))).toEqual([
      { name: "refresh", cadence: { every: "day", at: "23:30" } },
    ]);
    await harness.runJob("refresh");
    expect(yahoo.symbols()).toEqual(SYMBOLS);
    expect(harness.emitted).toEqual([{ contractId: "price-history@1", months: ["2030-07"] }]);
    expect(await latest("TNSE")).toBe(11);
  });

  it("does nothing when the plugin is off", async () => {
    await harness.dispatch("config.changed", { config: {} });
    await harness.runJob("refresh");
    expect(yahoo.asked).toEqual([]);
  });

  it("leaves out what no plugin asked about for a month", async () => {
    harness.clock.set("2030-08-14T21:30:00Z");
    await history(harness, { symbol: "TNSB" });
    harness.clock.set("2030-08-15T21:30:00Z");
    await harness.runJob("refresh");
    expect(yahoo.symbols()).toEqual(["TNSB"]);
  });

  it("stops asking once it is switched off halfway", async () => {
    yahoo.instead = (symbol) => {
      if (symbol === "TNSB") void harness.dispatch("config.changed", { config: {} });
      return undefined;
    };
    await harness.runJob("refresh");
    expect(yahoo.symbols()).toEqual(["TNSA", "TNSB"]);
  });
});

describe("a refresh on demand", () => {
  it("goes on when one symbol fails and another is no longer known", async () => {
    yahoo.instead = (symbol) => (symbol === "TNSB" ? json({}, 500) : undefined);
    delete yahoo.quotes.TNSD;
    expect(await refresh()).toEqual({
      status: 200,
      body: { updated: 3, unknown: 1, failed: 1, skipped: 0, months: ["2030-07"] },
    });
    expect(await Promise.all(SYMBOLS.map(latest))).toEqual([11, 10, 11, 10, 11]);
    expect((await cached()).map(({ status }) => status)).toEqual(["fresh", "failed", "fresh", "unknown", "fresh"]);

    yahoo.instead = undefined;
    yahoo.asked.length = 0;
    expect((await refresh({ which: "problems" })).body).toMatchObject({ updated: 1, unknown: 1 });
    expect(yahoo.symbols()).toEqual(["TNSB", "TNSD"]);
  });

  it("stops at once when Yahoo asks for a pause", async () => {
    yahoo.instead = (symbol) => (symbol === "TNSB" ? json({}, 429) : undefined);
    expect((await refresh()).body).toMatchObject({ updated: 1, failed: 1, skipped: 3 });
  });

  it("gives up after three failures in a row, and says so", async () => {
    yahoo.instead = down;
    expect(await refresh()).toEqual(refused("noAnswer"));
    expect(yahoo.asked).toHaveLength(3);
    expect(harness.emitted).toEqual([]);
  });

  it("refuses when the plugin is off, a choice it does not offer, and a viewer", async () => {
    expect(await refresh({ which: "some" })).toEqual(refused("which"));
    expect((await refresh({ which: "all" }, viewer)).status).toBe(403);
    await harness.dispatch("config.changed", { config: {} });
    expect(await refresh()).toEqual(refused("off"));
    expect(yahoo.asked).toEqual([]);
  });
});

describe("the page's table", () => {
  it("shows each instrument with its last close up to today", async () => {
    yahoo.quotes.TNSA?.closes.push(["2030-07-17", 99]);
    harness.clock.set("2030-07-17T08:00:00Z");
    await harness.runJob("refresh");
    harness.clock.set("2030-07-16T21:30:00Z");
    expect((await cached())[0]).toEqual({
      ...{ id: 1, symbol: "TNSA", exchange: null, yahooSymbol: "TNSA", currency: "EUR" },
      ...{ date: "2030-07-16", close: 11, updatedOn: "2030-07-17", status: "fresh" },
    });
  });

  it("shows an instrument Yahoo never answered about", async () => {
    await history(harness, { symbol: "TNSX" });
    harness.sql.exec(
      "INSERT INTO yahoo_prices_instruments (symbol, yahoo_symbol, asked_on) VALUES ('TNSZ', 'TNSZ', '2030-07-16')",
    );
    expect((await cached()).slice(-2)).toMatchObject([
      { symbol: "TNSX", date: null, close: null, updatedOn: null, status: "unknown" },
      { symbol: "TNSZ", status: "waiting" },
    ]);
  });
});
