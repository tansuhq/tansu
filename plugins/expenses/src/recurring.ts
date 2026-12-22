import { addMonths, MonthSchema, monthsInRange } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { and, asc, eq } from "drizzle-orm";
import type { CategoryStore } from "./categories.ts";
import { fieldErrors, readSpending, type SpendingFields } from "./fields.ts";
import type { Body, Refusal } from "./http.ts";
import { chunks } from "./ingest.ts";
import { categories, recurring, recurringMonths, transactions } from "./schema.ts";

/** How far back a new template may start: it writes every month since. */
const MAX_PAST_MONTHS = 120;

type Template = typeof recurring.$inferSelect;
type Values = SpendingFields & Pick<Template, "day" | "firstMonth" | "lastMonth">;
type Versioned = { id: number; version: number };

/** `day` of `month`, or its last day when the month is shorter. */
const dateIn = (month: string, day: number) => {
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, "0")}`;
};

export type RecurringStore = ReturnType<typeof recurringStore>;

/** `changed` hears the months the templates wrote in. */
export function recurringStore(
  { db, transaction, clock }: Pick<HostApi, "db" | "transaction" | "clock">,
  { ready, find: findCategory }: CategoryStore,
  changed: (months: string[]) => void,
) {
  const find = async (id: number) => (await db.select().from(recurring).where(eq(recurring.id, id)).limit(1))[0];

  /** Writes the rows each template still owes, up to the current month, and returns their months. */
  const fill = async (tx: HostApi["db"], templates: readonly Template[]): Promise<Set<string>> => {
    const now = clock.month();
    const written = new Set<string>();
    for (const template of templates) {
      const to = template.lastMonth !== null && template.lastMonth < now ? template.lastMonth : now;
      if (template.firstMonth > to) continue;
      const done = await tx
        .select({ month: recurringMonths.month })
        .from(recurringMonths)
        .where(eq(recurringMonths.recurringId, template.id));
      const had = new Set(done.map(({ month }) => month));
      const owed = [...monthsInRange({ from: template.firstMonth, to })].filter((month) => !had.has(month));
      const { categoryId, merchant, description, amount, day } = template;
      for (const chunk of chunks(owed)) {
        await tx.insert(transactions).values(
          chunk.map((month) => ({
            date: dateIn(month, day),
            precision: "day" as const,
            amount,
            categoryId,
            merchant,
            description,
          })),
        );
        await tx.insert(recurringMonths).values(chunk.map((month) => ({ recurringId: template.id, month })));
      }
      for (const month of owed) written.add(month);
    }
    return written;
  };
  const announce = (months: Set<string>) => {
    if (months.size > 0) changed([...months].sort());
  };

  const readValues = async (body: Body, current?: Template): Promise<Values | Refusal> => {
    const errors = fieldErrors();
    const spending = await readSpending(body, { find: findCategory }, errors);
    const { day, firstMonth } = body;
    const lastMonth = body.lastMonth ?? null;
    if (!Number.isInteger(day) || (day as number) < 1 || (day as number) > 31) errors.add("day", "day");
    const isMonth = (value: unknown): value is string => MonthSchema.safeParse(value).success;
    if (!isMonth(firstMonth)) errors.add("firstMonth", "month");
    else if (firstMonth !== current?.firstMonth && firstMonth < addMonths(clock.month(), -MAX_PAST_MONTHS))
      errors.add("firstMonth", "firstMonth");
    if (lastMonth !== null && !isMonth(lastMonth)) errors.add("lastMonth", "month");
    else if (lastMonth !== null && isMonth(firstMonth) && lastMonth < firstMonth) errors.add("lastMonth", "lastMonth");
    if (errors.any()) return { refused: "invalid", fields: errors.fields };
    return { ...spending, day: day as number, firstMonth: firstMonth as string, lastMonth: lastMonth as string | null };
  };

  return {
    /** Every template in creation order, with its category's name. */
    async list() {
      await ready();
      return db
        .select({
          id: recurring.id,
          version: recurring.version,
          categoryId: recurring.categoryId,
          category: categories.name,
          merchant: recurring.merchant,
          description: recurring.description,
          amount: recurring.amount,
          day: recurring.day,
          firstMonth: recurring.firstMonth,
          lastMonth: recurring.lastMonth,
        })
        .from(recurring)
        .innerJoin(categories, eq(categories.id, recurring.categoryId))
        .orderBy(asc(recurring.id));
    },

    /** Adds a template, and at once the rows of its months up to the current one. */
    async add(body: Body): Promise<{ id: number } | Refusal> {
      await ready();
      const values = await readValues(body);
      if ("refused" in values) return values;
      const { id, months } = await transaction(async (tx) => {
        const [template] = (await tx.insert(recurring).values(values).returning()) as [Template];
        return { id: template.id, months: await fill(tx, [template]) };
      });
      announce(months);
      return { id };
    },

    /** Changes a template: the rows it wrote stay as they are, the months it now owes are written. */
    async change({ id, version }: Versioned, body: Body): Promise<Versioned | Refusal> {
      await ready();
      const current = await find(id);
      if (!current) return { refused: "missing" };
      if (current.version !== version) return { refused: "stale" };
      const values = await readValues(body, current);
      if ("refused" in values) return values;
      const months = await transaction(async (tx) => {
        const [template] = await tx
          .update(recurring)
          .set({ ...values, version: version + 1 })
          .where(and(eq(recurring.id, id), eq(recurring.version, version)))
          .returning();
        return template ? fill(tx, [template]) : null;
      });
      if (!months) return { refused: "stale" };
      announce(months);
      return { id, version: version + 1 };
    },

    /** Deletes a template; the rows it wrote stay. */
    async remove({ id, version }: Versioned): Promise<{ id: number } | Refusal> {
      const [removed] = await db
        .delete(recurring)
        .where(and(eq(recurring.id, id), eq(recurring.version, version)))
        .returning({ id: recurring.id });
      return removed ?? { refused: (await find(id)) ? "stale" : "missing" };
    },

    /** The monthly job: every row owed, missed months included. */
    async fillAll(): Promise<void> {
      announce(await transaction(async (tx) => fill(tx, await tx.select().from(recurring))));
    },
  };
}
