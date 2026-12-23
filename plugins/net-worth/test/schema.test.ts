import { nameKey } from "@tansuhq/sdk";
import type { Harness } from "@tansuhq/sdk/testing";
import { eq } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accounts, balances } from "../src/schema.ts";
import { start } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start();
});
afterEach(() => harness.close());

const addAccount = async (name: string) => {
  const [row] = await harness.db
    .insert(accounts)
    .values({ name, nameKey: nameKey(name), class: "cash", liquid: true })
    .returning();
  return row as NonNullable<typeof row>;
};
const balance = (accountId: number, more: Partial<typeof balances.$inferInsert> = {}) =>
  harness.db
    .insert(balances)
    .values({ month: "2030-03", balance: 1_250, accountId, ...more })
    .returning();
/** SQLite's message: Drizzle wraps the driver's error. */
const refusal = async (write: PromiseLike<unknown>) => {
  const error = await Promise.resolve(write).then(
    () => null,
    (caught: Error) => caught,
  );
  return `${error?.message} ${(error?.cause as Error | undefined)?.message}`;
};

describe("the net-worth tables", () => {
  it.each([accounts, balances])("are mirrored by the Drizzle definitions (%#)", (table) => {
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

  it("keep an account's name unique whatever its case, and its class a known one", async () => {
    await addAccount("Società");
    expect(await refusal(addAccount(" SOCIETÀ "))).toMatch(/UNIQUE.*name_key/);
    const odd = { name: "Odd", nameKey: "odd", class: "crypto" as never, liquid: true };
    expect(await refusal(harness.db.insert(accounts).values(odd))).toMatch(/CHECK/);
    const vague = { name: "Vague", nameKey: "vague", class: "cash" as const, liquid: true, elsewhereFrom: "2030" };
    expect(await refusal(harness.db.insert(accounts).values(vague))).toMatch(/CHECK/);
  });

  it("keep an account that has balances, and refuse one that does not exist", async () => {
    const { id } = await addAccount("Conto");
    await balance(id);
    expect(await refusal(harness.db.delete(accounts).where(eq(accounts.id, id)))).toMatch(/FOREIGN KEY/);
    expect(await refusal(balance(id + 1))).toMatch(/FOREIGN KEY/);
  });

  it("hold one balance by hand for an account and month, beside those of connectors", async () => {
    const { id } = await addAccount("Conto");
    await balance(id);
    expect(await refusal(balance(id))).toMatch(/UNIQUE/);
    await balance(id, { connector: "csv:bank", externalId: "1" });
    await balance(id, { connector: "csv:card", externalId: "1" });
    expect(await refusal(balance(id, { connector: "csv:bank", externalId: "1" }))).toMatch(/UNIQUE/);
    expect(await refusal(balance(id, { connector: "csv:bank" }))).toMatch(/CHECK/);
    expect(await refusal(balance(id, { month: "2030-4" }))).toMatch(/CHECK/);
    expect(await refusal(balance(id, { month: "2030-04", balance: -1 }))).toMatch(/CHECK/);
    expect(await refusal(balance(id, { month: "2030-04", costBasis: -1 }))).toMatch(/CHECK/);
  });

  it("read an account's rows and a range of months through an index", () => {
    const plan = (where: string) =>
      JSON.stringify(harness.sql.all(`EXPLAIN QUERY PLAN SELECT * FROM net_worth_balances WHERE ${where}`));
    expect(plan("month >= '2030-03' AND month <= '2030-04' ORDER BY month, id")).toMatch(/net_worth_balances_month/);
    expect(plan("account_id = 1 AND month >= '2030-03'")).toMatch(/net_worth_balances_account/);
  });
});
