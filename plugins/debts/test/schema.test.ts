import { nameKey } from "@tansuhq/sdk";
import type { Harness } from "@tansuhq/sdk/testing";
import { eq } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { balances, liabilities } from "../src/schema.ts";
import { start } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start();
});
afterEach(() => harness.close());

const terms = { principal: 1_200_000, rate: 0.03, instalments: 120, firstMonth: "2030-04" };
const add = async (name: string, more: Partial<typeof liabilities.$inferInsert> = terms) => {
  const [row] = await harness.db
    .insert(liabilities)
    .values({ name, nameKey: nameKey(name), kind: "loan", ...more })
    .returning();
  return row as NonNullable<typeof row>;
};
const balance = (liabilityId: number, more: Partial<typeof balances.$inferInsert> = {}) =>
  harness.db
    .insert(balances)
    .values({ month: "2030-04", balance: 1_250, liabilityId, ...more })
    .returning();
/** SQLite's message: Drizzle wraps the driver's error. */
const refusal = async (write: PromiseLike<unknown>) => {
  const error = await Promise.resolve(write).then(
    () => null,
    (caught: Error) => caught,
  );
  return `${error?.message} ${(error?.cause as Error | undefined)?.message}`;
};

describe("the debts tables", () => {
  it.each([liabilities, balances])("are mirrored by the Drizzle definitions (%#)", (table) => {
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

  it("keep a liability's name unique whatever its case, and its kind a known one", async () => {
    await add("Città");
    expect(await refusal(add(" CITTÀ "))).toMatch(/UNIQUE.*name_key/);
    expect(await refusal(add("Odd", { kind: "overdraft" as never }))).toMatch(/CHECK/);
  });

  it("take all of the terms or none, and none that cannot be", async () => {
    expect(await add("Card", { kind: "credit" })).toMatchObject({ principal: null, rate: null });
    expect(await add("Free", { ...terms, rate: 0 })).toMatchObject({ ...terms, rate: 0 });
    for (const wrong of [
      ...Object.keys(terms).map((field) => ({ [field]: null })),
      { principal: 0 },
      { rate: -0.01 },
      { rate: 1.01 },
      { instalments: 0 },
      { instalments: 601 },
      { firstMonth: "2030-4" },
    ])
      expect(await refusal(add("Wrong", { ...terms, ...wrong })), JSON.stringify(wrong)).toMatch(/CHECK/);
  });

  it("keep a debt that has balances, and refuse one that does not exist", async () => {
    const { id } = await add("Van");
    await balance(id);
    expect(await refusal(harness.db.delete(liabilities).where(eq(liabilities.id, id)))).toMatch(/FOREIGN KEY/);
    expect(await refusal(balance(id + 1))).toMatch(/FOREIGN KEY/);
  });

  it("hold one balance by hand for a debt and month, beside those of connectors", async () => {
    const { id } = await add("Van");
    await balance(id);
    expect(await refusal(balance(id))).toMatch(/UNIQUE/);
    await balance(id, { connector: "csv:bank", externalId: "1" });
    await balance(id, { connector: "csv:card", externalId: "1" });
    expect(await refusal(balance(id, { connector: "csv:bank", externalId: "1" }))).toMatch(/UNIQUE/);
    expect(await refusal(balance(id, { connector: "csv:bank" }))).toMatch(/CHECK/);
    for (const wrong of [{ month: "2030-5" }, { balance: -1 }, { payment: -1 }, { interest: -1 }])
      expect(await refusal(balance(id, { month: "2030-05", ...wrong })), JSON.stringify(wrong)).toMatch(/CHECK/);
  });

  it("read a debt's rows and a range of months through an index", () => {
    const plan = (where: string) =>
      JSON.stringify(harness.sql.all(`EXPLAIN QUERY PLAN SELECT * FROM debts_balances WHERE ${where}`));
    expect(plan("month >= '2030-03' AND month <= '2030-04' ORDER BY month, id")).toMatch(/debts_balances_month/);
    expect(plan("liability_id = 1 AND month >= '2030-03'")).toMatch(/debts_balances_liability/);
  });
});
