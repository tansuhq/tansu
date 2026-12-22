import type { HostApi } from "@tansuhq/sdk";
import { and, asc, count, eq, ne } from "drizzle-orm";
import { nameKey } from "./names.ts";
import { categories, flags, transactions } from "./schema.ts";
import { STARTER_CATEGORIES } from "./starter-categories.ts";

const MAX_NAME = 100;
const STARTER_FLAG = "starter-categories";

/** Why a write was refused: `fields` maps a form field to an i18n key. */
export type Refusal =
  { refused: "invalid"; fields: Record<string, string> } | { refused: "stale" } | { refused: "missing" };

type Edit = { name: string; fixed: boolean };
type Versioned = { id: number; version: number };

export type CategoryStore = ReturnType<typeof categoryStore>;

export function categoryStore(api: Pick<HostApi, "db" | "instance">) {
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

  const find = async (id: number) => (await db.select().from(categories).where(eq(categories.id, id)).limit(1))[0];

  const checkEdit = async ({ name, fixed }: Edit, except = 0) => {
    const trimmed = name.trim();
    if (trimmed === "" || trimmed.length > MAX_NAME) return invalid("name", "categoryName");
    const key = nameKey(trimmed);
    const taken = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.nameKey, key), ne(categories.id, except)))
      .limit(1);
    return taken.length > 0 ? invalid("name", "categoryTaken") : { name: trimmed, nameKey: key, fixed };
  };

  return {
    ready,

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
      return row as { id: number };
    },

    async change({ id, version, ...edit }: Versioned & Edit): Promise<Versioned | Refusal> {
      await ready();
      if (!(await find(id))) return { refused: "missing" };
      const values = await checkEdit(edit, id);
      if ("refused" in values) return values;
      const changed = await db
        .update(categories)
        .set({ ...values, version: version + 1 })
        .where(and(eq(categories.id, id), eq(categories.version, version)))
        .returning({ id: categories.id, version: categories.version });
      return changed[0] ?? { refused: "stale" };
    },

    /** Deletes a category; one with transactions needs `moveTo`, the category that takes them over. */
    async remove({ id, version, moveTo }: Versioned & { moveTo: number | null }): Promise<{ moved: number } | Refusal> {
      await ready();
      const category = await find(id);
      if (!category) return { refused: "missing" };
      if (category.version !== version) return { refused: "stale" };
      if (moveTo !== null && (moveTo === id || !(await find(moveTo)))) return invalid("moveTo", "categoryTarget");
      const [used] = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.categoryId, id))
        .limit(1);
      if (used && moveTo === null) return invalid("moveTo", "categoryInUse");
      // Moved first: stopping half way leaves an empty category, never an
      // expense without one. The foreign key refuses the delete otherwise.
      const moved =
        moveTo === null
          ? []
          : await db
              .update(transactions)
              .set({ categoryId: moveTo })
              .where(eq(transactions.categoryId, id))
              .returning({ id: transactions.id });
      await db.delete(categories).where(eq(categories.id, id));
      return { moved: moved.length };
    },
  };
}

const invalid = (field: string, key: string): Refusal => ({
  refused: "invalid",
  fields: { [field]: `expenses:errors.${key}` },
});
