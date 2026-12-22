import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import { eq } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "../src/index.ts";
import { nameKey } from "../src/names.ts";
import { entries, sources } from "../src/schema.ts";

const dir = new URL("..", import.meta.url).pathname;
let harness: Harness;
beforeEach(async () => {
  harness = await createHarness({ dir, plugin });
});
afterEach(() => harness.close());

const addSource = async (name: string) => {
  const [row] = await harness.db
    .insert(sources)
    .values({ name, nameKey: nameKey(name), kind: "work" })
    .returning();
  return row as NonNullable<typeof row>;
};
const entry = (sourceId: number, more: Partial<typeof entries.$inferInsert> = {}) =>
  harness.db
    .insert(entries)
    .values({ month: "2030-03", amount: 1_250, sourceId, ...more })
    .returning();
/** SQLite's message: Drizzle wraps the driver's error. */
const refusal = async (write: PromiseLike<unknown>) => {
  const error = await Promise.resolve(write).then(
    () => null,
    (caught: Error) => caught,
  );
  return `${error?.message} ${(error?.cause as Error | undefined)?.message}`;
};

describe("the income tables", () => {
  it.each([sources, entries])("are mirrored by the Drizzle definitions (%#)", (table) => {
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

  it("keep a source's name unique whatever its case, and its kind a known one", async () => {
    await addSource("Società");
    expect(await refusal(addSource(" SOCIETÀ "))).toMatch(/UNIQUE.*name_key/);
    const odd = { name: "Odd", nameKey: "odd", kind: "salary" as never };
    expect(await refusal(harness.db.insert(sources).values(odd))).toMatch(/CHECK/);
  });

  it("keep a source that has entries, and refuse one that does not exist", async () => {
    const { id } = await addSource("Day job");
    await entry(id);
    expect(await refusal(harness.db.delete(sources).where(eq(sources.id, id)))).toMatch(/FOREIGN KEY/);
    expect(await refusal(entry(id + 1))).toMatch(/FOREIGN KEY/);
  });

  it("hold several entries for one source and month, one per connector and external id", async () => {
    const { id } = await addSource("Day job");
    await entry(id);
    await entry(id, { amount: -300 });
    await entry(id, { connector: "csv:bank", externalId: "1" });
    await entry(id, { connector: "csv:card", externalId: "1" });
    expect(await refusal(entry(id, { connector: "csv:bank", externalId: "1" }))).toMatch(/UNIQUE/);
    expect(await refusal(entry(id, { connector: "csv:bank" }))).toMatch(/CHECK/);
    expect(await refusal(entry(id, { month: "2030-3" }))).toMatch(/CHECK/);
    expect(await refusal(entry(id, { amount: 12.5 }))).toMatch(/REAL|INTEGER/);
  });

  it("read a range of months and a source's rows through an index", () => {
    const plan = (where: string) =>
      JSON.stringify(harness.sql.all(`EXPLAIN QUERY PLAN SELECT * FROM income_entries WHERE ${where}`));
    expect(plan("month >= '2030-03' AND month <= '2030-04' ORDER BY month, id")).toMatch(/income_entries_month/);
    expect(plan("source_id = 1 AND month >= '2030-03'")).toMatch(/income_entries_source/);
  });
});
