import { type ExpenseRow, ExpenseRowSchema, MonthSchema } from "@tansuhq/contracts";
import {
  type CsvValue,
  chunks,
  type ExportTable,
  type HostApi,
  type ImportResult,
  nameKey,
  type PluginExport,
} from "@tansuhq/sdk";
import { asc, eq, sql } from "drizzle-orm";
import type { CategoryStore } from "./categories.ts";
import { categoryIds } from "./ingest.ts";
import type { RecurringStore } from "./recurring.ts";
import { categories, recurring, recurringMonths, transactions } from "./schema.ts";

// The plugin's part of the instance's export, and its way back. Rows carry
// no ids: another instance has its own. A category goes by its name, an
// expense by what it says.

/** What a template says, besides its category. */
const TEMPLATE = {
  merchant: recurring.merchant,
  description: recurring.description,
  amount: recurring.amount,
  day: recurring.day,
  firstMonth: recurring.firstMonth,
  lastMonth: recurring.lastMonth,
};

/** `api.exportData`: `categories` and `recurring` in creation order, `transactions` by date. */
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
    {
      name: "recurring",
      format: "csv",
      rows: (
        await db
          .select({
            category: categories.name,
            ...TEMPLATE,
            // The months it has written, so that a restore does not write them again.
            months: sql<string>`(SELECT coalesce(group_concat(month, ' ' ORDER BY month), '') FROM ${recurringMonths}
              WHERE ${recurringMonths.recurringId} = ${recurring.id})`,
          })
          .from(recurring)
          .innerJoin(categories, eq(categories.id, recurring.categoryId))
          .orderBy(asc(recurring.id))
      ).map((row) => ({ ...row })),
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

type ImportedTemplate = Pick<ExpenseRow, "category"> &
  Omit<typeof recurring.$inferInsert, "id" | "categoryId" | "version"> & { months: string[] };

const readTemplate = ({ months, ...line }: Line): ImportedTemplate | null => {
  const isMonth = (value: unknown): value is string => MonthSchema.safeParse(value).success;
  const { day, firstMonth, lastMonth = null } = line;
  // Its amount, category and texts follow the rules of the rows it writes.
  const spending = readTransaction({ ...line, date: `${firstMonth}-01`, precision: "month" });
  const written = typeof months === "string" ? months.split(" ").filter((month) => month !== "") : null;
  if (!spending || !written?.every(isMonth) || !isMonth(firstMonth)) return null;
  if (typeof day !== "number" || !Number.isInteger(day) || day < 1 || day > 31) return null;
  if (lastMonth !== null && (!isMonth(lastMonth) || lastMonth < firstMonth)) return null;
  const { amount, category, merchant = null, description = null } = spending;
  return { amount, category, merchant, description, day, firstMonth, lastMonth, months: [...new Set(written)] };
};
const templateKey = (row: Omit<typeof recurring.$inferInsert, "id" | "version">) =>
  JSON.stringify([row.categoryId, row.merchant, row.description, row.amount, row.day, row.firstMonth, row.lastMonth]);

/** Everything a row entered by hand says: two rows with one key are the same expense, or bought twice. */
const contentKey = (row: Omit<typeof transactions.$inferInsert, "id" | "version">) =>
  JSON.stringify([row.date, row.precision, row.amount, row.categoryId, row.merchant, row.description]);
const sourceKey = (source: string | null, externalId: string | null) => JSON.stringify([source, externalId]);

/**
 * `api.importData`: adds what this instance lacks, in one transaction, and
 * changes nothing it has. A connector's row is known by its source and
 * external id. A row entered by hand is known by its content, counted: two
 * equal rows in the file and one here add one. A template is known by its
 * content. The result counts expenses, templates and the categories added.
 */
export function importExpenses(
  api: Pick<HostApi, "transaction">,
  { insteadOfStarterSet, ready }: CategoryStore,
  { fillAll }: RecurringStore,
  changed: () => void,
) {
  return async (data: PluginExport): Promise<ImportResult> => {
    const lines = rowsOf(data, "transactions");
    const imported = lines.map(readTransaction).filter((row) => row !== null);
    const templateLines = rowsOf(data, "recurring");
    const templates = templateLines.map(readTemplate).filter((row) => row !== null);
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
        const ids = await categoryIds(tx, [...imported, ...templates]);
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

        const templatesHere = new Set((await tx.select().from(recurring)).map(templateKey));
        let templatesAdded = 0;
        for (const { category, months, ...template } of templates) {
          const values = { ...template, categoryId: ids.get(nameKey(category)) as number };
          if (templatesHere.has(templateKey(values))) continue;
          templatesHere.add(templateKey(values));
          templatesAdded += 1;
          const [{ id }] = (await tx.insert(recurring).values(values).returning({ id: recurring.id })) as [
            { id: number },
          ];
          for (const chunk of chunks(months))
            await tx.insert(recurringMonths).values(chunk.map((month) => ({ recurringId: id, month })));
        }
        const written = missing.length + templatesAdded;
        return { inserted: written + added, updated: 0, skipped: lines.length + templateLines.length - written };
      });

    // A file that brings categories stands in for the starter set, so that a
    // restore gives back the colours, and nothing the user had removed.
    const restores = names.length > 0;
    if (!restores) await ready();
    const result = await (restores ? insteadOfStarterSet(write) : write());
    if (result.inserted > 0) changed();
    // The months since the export that its templates still owe.
    await fillAll();
    return result;
  };
}
