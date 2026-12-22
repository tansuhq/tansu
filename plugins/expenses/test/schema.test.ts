import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { eq } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/index.ts";
import { nameKey } from "../src/names.ts";
import { categories, flags, recurring, recurringMonths, transactions } from "../src/schema.ts";

const dir = new URL("..", import.meta.url).pathname;
let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
});
afterEach(() => harness.close());

const addCategory = async (name: string, fixed = false) => {
  const [row] = await harness.db
    .insert(categories)
    .values({ name, nameKey: nameKey(name), fixed })
    .returning();
  return row as NonNullable<typeof row>;
};
const expense = (categoryId: number, more: Partial<typeof transactions.$inferInsert> = {}) =>
  harness.db
    .insert(transactions)
    .values({ date: "2030-03-14", precision: "day", amount: 1_250, categoryId, ...more })
    .returning();
/** SQLite's message: Drizzle wraps the driver's error. */
const refusal = async (write: Promise<unknown>) => {
  const error = await write.then(
    () => null,
    (caught: Error) => caught,
  );
  return `${error?.message} ${(error?.cause as Error | undefined)?.message}`;
};

describe("the expenses tables", () => {
  it.each([categories, transactions, flags, recurring, recurringMonths])(
    "are mirrored by the Drizzle definitions (%#)",
    (table) => {
      const { name, columns, foreignKeys } = getTableConfig(table);
      const sql = harness.sql.all(`PRAGMA table_info(${name})`) as {
        name: string;
        type: string;
        notnull: number;
        pk: number;
        dflt_value: string | null;
      }[];
      expect(
        sql.map((c) => ({
          name: c.name,
          type: c.type,
          notNull: c.notnull === 1 || c.pk === 1,
          hasDefault: c.dflt_value !== null,
        })),
      ).toEqual(
        columns.map((c) => ({
          name: c.name,
          type: c.getSQLType().toUpperCase(),
          notNull: c.notNull || c.primary,
          hasDefault: c.default !== undefined,
        })),
      );
      const links = harness.sql.all(`PRAGMA foreign_key_list(${name})`) as Record<string, string>[];
      expect(links.map((link) => [link.from, link.table, link.to, link.on_delete])).toEqual(
        foreignKeys.map((key) => {
          const { columns: from, foreignTable, foreignColumns: to } = key.reference();
          return [from[0]?.name, getTableConfig(foreignTable).name, to[0]?.name, key.onDelete?.toUpperCase()];
        }),
      );
    },
  );

  it("keep a category's name unique whatever its case, accents included", async () => {
    await addCategory("Città");
    expect(await refusal(addCategory(" CITTÀ "))).toMatch(/UNIQUE.*name_key/);
    expect(await refusal(addCategory("citta\u0300"))).toMatch(/UNIQUE.*name_key/);
    await addCategory("Citta");
  });

  it("never give a deleted category's place in the order to a new one", async () => {
    await addCategory("Lodging", true);
    const last = await addCategory("Food");
    await harness.db.delete(categories).where(eq(categories.id, last.id));
    expect((await addCategory("Garden")).id).toBeGreaterThan(last.id);
  });

  it("keep a category that has transactions, and refuse one that does not exist", async () => {
    const food = await addCategory("Food");
    await expense(food.id);
    expect(await refusal(Promise.resolve(harness.db.delete(categories).where(eq(categories.id, food.id))))).toMatch(
      /FOREIGN KEY/,
    );
    expect(await refusal(expense(food.id + 1))).toMatch(/FOREIGN KEY/);
  });

  it("store a refund and a month-precision row, dated the first of the month", async () => {
    const { id } = await addCategory("Food");
    expect(await expense(id, { amount: -300 })).toMatchObject([{ amount: -300, source: null, version: 1 }]);
    expect(await expense(id, { date: "2030-03-01", precision: "month" })).toHaveLength(1);
    expect(await refusal(expense(id, { precision: "month" }))).toMatch(/CHECK/);
    expect(await refusal(expense(id, { amount: 12.5 }))).toMatch(/REAL|INTEGER/);
  });

  it("hold one row per source and external id, and neither without the other", async () => {
    const { id } = await addCategory("Food");
    await expense(id, { source: "csv:bank", externalId: "1" });
    await expense(id, { source: "csv:card", externalId: "1" });
    expect(await refusal(expense(id, { source: "csv:bank", externalId: "1" }))).toMatch(/UNIQUE/);
    expect(await refusal(expense(id, { source: "csv:bank" }))).toMatch(/CHECK/);
    await expense(id);
    await expense(id);
  });

  it("read a month and a category's rows through an index", () => {
    const plan = (where: string) =>
      JSON.stringify(harness.sql.all(`EXPLAIN QUERY PLAN SELECT * FROM expenses_transactions WHERE ${where}`));
    expect(plan("date >= '2030-03-01' AND date < '2030-04-01' ORDER BY date, id")).toMatch(
      /expenses_transactions_date/,
    );
    expect(plan("category_id = 1 AND date >= '2030-03-01'")).toMatch(/expenses_transactions_category/);
  });
});
