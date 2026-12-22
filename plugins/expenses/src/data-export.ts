import { type ExpenseRow, ExpenseRowSchema } from "@tansuhq/contracts";
import type { CsvValue, ExportTable, HostApi, ImportResult, PluginExport } from "@tansuhq/sdk";
import { asc, eq } from "drizzle-orm";
import type { CategoryStore } from "./categories.ts";
import { categoryIds, chunks } from "./ingest.ts";
import { nameKey } from "./names.ts";
import { categories, transactions } from "./schema.ts";

// The plugin's part of the instance's export, and its way back. Rows carry
// no ids: another instance has its own. A category goes by its name, an
// expense by what it says.

/** `api.exportData`: `categories` in creation order, `transactions` by date. */
export async function exportExpenses({ db }: Pick<HostApi, "db">, { ready }: CategoryStore): Promise<ExportTable[]> {
  await ready();
  return [
    {
      name: "categories",
      format: "csv",
      rows: await db
        .select({ name: categories.name, fixed: categories.fixed })
        .from(categories)
        .orderBy(asc(categories.id)),
    },
    {
      name: "transactions",
      format: "csv",
      rows: await db
        .select({
          date: transactions.date,
          precision: transactions.precision,
          amount: transactions.amount,
          category: categories.name,
          merchant: transactions.merchant,
          description: transactions.description,
          source: transactions.source,
          externalId: transactions.externalId,
        })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .orderBy(asc(transactions.date), asc(transactions.id)),
    },
  ];
}

type Line = Readonly<Record<string, CsvValue>>;
type Imported = ExpenseRow & { source: string | null; externalId: string | null };

const rowsOf = (data: PluginExport, name: string): readonly Line[] => {
  const table = data.tables.find((each) => each.name === name);
  return table?.format === "csv" ? table.rows : [];
};

const readCategory = ({ name, fixed }: Line) => {
  const trimmed = typeof name === "string" ? name.trim() : "";
  return trimmed !== "" && trimmed.length <= 100 && typeof fixed === "boolean" ? { name: trimmed, fixed } : null;
};

const readTransaction = ({ source = null, externalId = null, ...line }: Line): Imported | null => {
  const given = Object.fromEntries(Object.entries(line).filter(([, value]) => value !== null));
  const parsed = ExpenseRowSchema.safeParse(given);
  // A connector's row has both, one entered by hand neither.
  const marked = typeof source === "string" && typeof externalId === "string" && source !== "" && externalId !== "";
  if (!parsed.success || !(marked || (source === null && externalId === null))) return null;
  return { ...parsed.data, source: source as string | null, externalId: externalId as string | null };
};

/** Everything a row entered by hand says: two rows with one key are the same expense, or bought twice. */
const contentKey = (row: Omit<typeof transactions.$inferInsert, "id" | "version">) =>
  JSON.stringify([row.date, row.precision, row.amount, row.categoryId, row.merchant, row.description]);
const sourceKey = (source: string | null, externalId: string | null) => JSON.stringify([source, externalId]);

/**
 * `api.importData`: adds what this instance lacks, in one transaction, and
 * changes nothing it has. A connector's row is known by its source and
 * external id. A row entered by hand is known by its content, counted: two
 * equal rows in the file and one here add one. The result counts expenses,
 * and the categories added.
 */
export function importExpenses(
  api: Pick<HostApi, "transaction">,
  { insteadOfStarterSet, ready }: CategoryStore,
  changed: () => void,
) {
  return async (data: PluginExport): Promise<ImportResult> => {
    const lines = rowsOf(data, "transactions");
    const imported = lines.map(readTransaction).filter((row) => row !== null);
    const names = rowsOf(data, "categories")
      .map(readCategory)
      .filter((category) => category !== null);

    const write = () =>
      api.transaction(async (tx) => {
        const known = new Set((await tx.select({ key: categories.nameKey }).from(categories)).map(({ key }) => key));
        const before = known.size;
        for (const { name, fixed } of names) {
          const key = nameKey(name);
          if (known.has(key)) continue;
          known.add(key);
          await tx.insert(categories).values({ name, nameKey: key, fixed });
        }
        const ids = await categoryIds(tx, imported);
        const added = new Set([...known, ...ids.keys()]).size - before;

        const seen = new Set<string>();
        const here = new Map<string, number>();
        for (const row of await tx.select().from(transactions))
          if (row.source !== null) seen.add(sourceKey(row.source, row.externalId));
          else here.set(contentKey(row), (here.get(contentKey(row)) ?? 0) + 1);

        const missing: (typeof transactions.$inferInsert)[] = [];
        for (const { category, merchant = null, description = null, ...row } of imported) {
          const values = { ...row, merchant, description, categoryId: ids.get(nameKey(category)) as number };
          if (row.source === null) {
            const left = here.get(contentKey(values)) ?? 0;
            here.set(contentKey(values), left - 1);
            if (left > 0) continue;
          } else {
            const key = sourceKey(row.source, row.externalId);
            if (seen.has(key)) continue;
            seen.add(key);
          }
          missing.push(values);
        }
        for (const chunk of chunks(missing)) await tx.insert(transactions).values(chunk);
        return { inserted: missing.length + added, updated: 0, skipped: lines.length - missing.length };
      });

    // A file that brings categories stands in for the starter set, so that a
    // restore gives back the colours, and nothing the user had removed.
    if (names.length > 0) return done(await insteadOfStarterSet(write), changed);
    await ready();
    return done(await write(), changed);
  };
}

const done = (result: ImportResult, changed: () => void) => {
  if (result.inserted > 0) changed();
  return result;
};
