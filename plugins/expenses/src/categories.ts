import { type HostApi, invalid, nameKey, type Refusal } from "@tansuhq/sdk";
import { and, asc, count, eq, ne } from "drizzle-orm";
import { categories, flags, recurring, transactions } from "./schema.ts";
import { STARTER_CATEGORIES } from "./starter-categories.ts";

const MAX_NAME = 100;
const STARTER_FLAG = "starter-categories";

type Edit = { name: string; fixed: boolean };
type Versioned = { id: number; version: number };

export type CategoryStore = ReturnType<typeof categoryStore>;

/** `changed` hears of each write: a category can touch every month. */
export function categoryStore(api: Pick<HostApi, "db" | "transaction" | "instance">, changed: () => void) {
  const { db } = api;

  // The instance's language is unknown until the admin's setup, which comes
  // after the plugin's own: the starter set waits for the first use.
  let starting: Promise<void> | null = null;
  const addStarterSet = async () => {
    const done = await db.select().from(flags).where(eq(flags.name, STARTER_FLAG)).limit(1);
    if (done.length > 0) return;
    const language = api.instance.language === "it" ? "it" : "en";
    const rows = STARTER_CATEGORIES.map((starter) => ({
      name: starter[language],
      nameKey: nameKey(starter[language]),
      fixed: starter.fixed,
    }));
    // One statement, then the flag: a crash in between adds nothing twice.
    await db.insert(categories).values(rows).onConflictDoNothing();
    await db.insert(flags).values({ name: STARTER_FLAG }).onConflictDoNothing();
  };
  /** Resolves once this instance has had its starter categories; every read and write waits for it. */
  const ready = () => {
    starting ??= addStarterSet().catch((error: unknown) => {
      starting = null;
      throw error;
    });
    return starting;
  };

  /**
   * Runs `write`, whose categories replace the starter set on an instance
   * that has not had it yet. When `write` fails, the set is added after all.
   */
  const insteadOfStarterSet = async <T>(write: () => Promise<T>): Promise<T> => {
    if (starting) {
      await starting;
      return write();
    }
    const written = write();
    starting = written
      .then(() => db.insert(flags).values({ name: STARTER_FLAG }).onConflictDoNothing())
      .then(() => undefined)
      .catch(addStarterSet);
    const result = await written;
    await starting;
    return result;
  };

  const find = async (id: number) => (await db.select().from(categories).where(eq(categories.id, id)).limit(1))[0];

  const checkEdit = async ({ name, fixed }: Edit, except = 0) => {
    const trimmed = name.trim();
    if (trimmed === "" || trimmed.length > MAX_NAME) return invalid("name", "expenses:errors.categoryName");
    const key = nameKey(trimmed);
    const taken = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.nameKey, key), ne(categories.id, except)))
      .limit(1);
    return taken.length > 0 ? invalid("name", "expenses:errors.categoryTaken") : { name: trimmed, nameKey: key, fixed };
  };

  return {
    ready,
    insteadOfStarterSet,
    find,

    /** Every category in creation order, with how many transactions it has. */
    async list() {
      await ready();
      return db
        .select({
          id: categories.id,
          name: categories.name,
          fixed: categories.fixed,
          version: categories.version,
          transactions: count(transactions.id),
        })
        .from(categories)
        .leftJoin(transactions, eq(transactions.categoryId, categories.id))
        .groupBy(categories.id)
        .orderBy(asc(categories.id));
    },

    async add(edit: Edit): Promise<{ id: number } | Refusal> {
      await ready();
      const values = await checkEdit(edit);
      if ("refused" in values) return values;
      const [row] = await db.insert(categories).values(values).returning({ id: categories.id });
      changed();
      return row as { id: number };
    },

    async change({ id, version, ...edit }: Versioned & Edit): Promise<Versioned | Refusal> {
      await ready();
      if (!(await find(id))) return { refused: "missing" };
      const values = await checkEdit(edit, id);
      if ("refused" in values) return values;
      const written = await db
        .update(categories)
        .set({ ...values, version: version + 1 })
        .where(and(eq(categories.id, id), eq(categories.version, version)))
        .returning({ id: categories.id, version: categories.version });
      if (!written[0]) return { refused: "stale" };
      changed();
      return written[0];
    },

    /** Deletes a category; one with transactions, or a template that writes them, needs `moveTo`, the category that takes them over. */
    async remove({ id, version, moveTo }: Versioned & { moveTo: number | null }): Promise<{ moved: number } | Refusal> {
      await ready();
      const category = await find(id);
      if (!category) return { refused: "missing" };
      if (category.version !== version) return { refused: "stale" };
      if (moveTo !== null && (moveTo === id || !(await find(moveTo))))
        return invalid("moveTo", "expenses:errors.categoryTarget");
      if (moveTo === null)
        for (const table of [transactions, recurring]) {
          const used = await db.select({ id: table.id }).from(table).where(eq(table.categoryId, id)).limit(1);
          if (used.length > 0) return invalid("moveTo", "expenses:errors.categoryInUse");
        }
      const moved = await api.transaction(async (tx) => {
        let rows: { id: number }[] = [];
        if (moveTo !== null) {
          rows = await tx
            .update(transactions)
            .set({ categoryId: moveTo })
            .where(eq(transactions.categoryId, id))
            .returning({ id: transactions.id });
          await tx.update(recurring).set({ categoryId: moveTo }).where(eq(recurring.categoryId, id));
        }
        await tx.delete(categories).where(eq(categories.id, id));
        return rows;
      });
      changed();
      return { moved: moved.length };
    },
  };
}
