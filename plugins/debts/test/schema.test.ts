import { nameKey } from "@tansuhq/sdk";
import type { Harness } from "@tansuhq/sdk/testing";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { liabilities } from "../src/schema.ts";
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
/** SQLite's message: Drizzle wraps the driver's error. */
const refusal = async (write: PromiseLike<unknown>) => {
  const error = await Promise.resolve(write).then(
    () => null,
    (caught: Error) => caught,
  );
  return `${error?.message} ${(error?.cause as Error | undefined)?.message}`;
};

describe("the debts tables", () => {
  it.each([liabilities])("are mirrored by the Drizzle definitions (%#)", (table) => {
    const { name, columns } = getTableConfig(table);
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
});
