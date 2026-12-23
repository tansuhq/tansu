import type { Harness } from "@tansuhq/sdk/testing";
import { eq } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { instruments, prices, transactions } from "../src/schema.ts";
import { start } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start();
});
afterEach(() => harness.close());

const addInstrument = async (symbol: string, exchange: string | null = null) => {
  const [row] = await harness.db.insert(instruments).values({ name: symbol, symbol, exchange }).returning();
  return row as NonNullable<typeof row>;
};
const trade = (instrumentId: number, more: Partial<typeof transactions.$inferInsert> = {}) =>
  harness.db
    .insert(transactions)
    .values({ date: "2030-04-02", kind: "buy", quantity: 1.5, amount: 1_250, instrumentId, ...more })
    .returning();
/** SQLite's message: Drizzle wraps the driver's error. */
const refusal = async (write: PromiseLike<unknown>) => {
  const error = await Promise.resolve(write).then(
    () => null,
    (caught: Error) => caught,
  );
  return `${error?.message} ${(error?.cause as Error | undefined)?.message}`;
};

describe("the investments tables", () => {
  it.each([instruments, transactions, prices])("are mirrored by the Drizzle definitions (%#)", (table) => {
    const { name, columns, foreignKeys } = getTableConfig(table);
    const sql = harness.sql.all(`PRAGMA table_info(${name})`) as {
      name: string;
      type: string;
      notnull: number;
      pk: number;
      dflt_value: string | null;
    }[];
    expect(sql.map((c) => [c.name, c.type, c.notnull === 1 || c.pk === 1, c.dflt_value !== null])).toEqual(
      columns.map((c) => [c.name, c.getSQLType().toUpperCase(), c.notNull || c.primary, c.default !== undefined]),
    );
    const links = harness.sql.all(`PRAGMA foreign_key_list(${name})`) as Record<string, string>[];
    expect(links.map((link) => [link.from, link.table, link.to, link.on_delete])).toEqual(
      foreignKeys.map((key) => {
        const { columns: from, foreignTable, foreignColumns: to } = key.reference();
        return [from[0]?.name, getTableConfig(foreignTable).name, to[0]?.name, key.onDelete?.toUpperCase()];
      }),
    );
  });

  it("tell instruments apart by symbol and exchange, one of which may be missing", async () => {
    await addInstrument("ACME");
    await addInstrument("ACME", "XETR");
    expect(await refusal(addInstrument("ACME"))).toMatch(/UNIQUE/);
    expect(await refusal(addInstrument("ACME", "XETR"))).toMatch(/UNIQUE/);
    for (const [symbol, exchange] of [
      ["acme", "XLON"],
      ["", null],
      ["ACME", "xlon"],
      ["ACME", "XLONG"],
    ] as const)
      expect(await refusal(addInstrument(symbol, exchange))).toMatch(/CHECK/);
  });

  it("keep an instrument that has transactions, and refuse one that does not exist", async () => {
    const { id } = await addInstrument("ACME");
    await trade(id);
    expect(await refusal(harness.db.delete(instruments).where(eq(instruments.id, id)))).toMatch(/FOREIGN KEY/);
    expect(await refusal(trade(id + 1))).toMatch(/FOREIGN KEY/);
  });

  it("give units to a trade and none to a dividend or a fee", async () => {
    const { id } = await addInstrument("ACME");
    expect(await trade(id, { kind: "dividend", quantity: 0 })).toMatchObject([{ fees: 0, quantity: 0 }]);
    for (const wrong of [
      { quantity: 0 },
      { quantity: -1 },
      { kind: "sell" as const, quantity: 0 },
      { kind: "dividend" as const },
      { kind: "fee" as const },
      { kind: "split" as never },
      { amount: -1 },
      { fees: -1 },
      { date: "2030-04" },
    ])
      expect(await refusal(trade(id, wrong)), JSON.stringify(wrong)).toMatch(/CHECK/);
  });

  it("hold a connector's row once", async () => {
    const { id } = await addInstrument("ACME");
    const row = { connector: "csv:broker", externalId: "1" };
    await trade(id, row);
    await trade(id, { ...row, connector: "csv:other" });
    expect(await refusal(trade(id, row))).toMatch(/UNIQUE/);
    expect(await refusal(trade(id, { connector: "csv:broker" }))).toMatch(/CHECK/);
  });

  it("hold one price above zero for an instrument and a day", async () => {
    const { id } = await addInstrument("ACME");
    const price = (more: Partial<typeof prices.$inferInsert> = {}) =>
      harness.db.insert(prices).values({ instrumentId: id, date: "2030-04-02", price: 10.1234, ...more });
    await price();
    expect(await refusal(price())).toMatch(/UNIQUE/);
    expect(await refusal(price({ date: "2030-04-03", instrumentId: id + 1 }))).toMatch(/FOREIGN KEY/);
    for (const wrong of [{ price: 0 }, { price: -1 }, { date: "2030-04" }])
      expect(await refusal(price({ date: "2030-04-03", ...wrong }))).toMatch(/CHECK/);
  });

  it("read an instrument's rows and a range of dates through an index", () => {
    const plan = (where: string) =>
      JSON.stringify(harness.sql.all(`EXPLAIN QUERY PLAN SELECT * FROM investments_transactions WHERE ${where}`));
    expect(plan("date >= '2030-03-01' ORDER BY date, id")).toMatch(/investments_transactions_date/);
    expect(plan("instrument_id = 1 ORDER BY date")).toMatch(/investments_transactions_instrument/);
  });
});
