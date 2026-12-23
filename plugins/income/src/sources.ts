import { type IncomeKind, IncomeKindSchema } from "@tansuhq/contracts";
import { type FormBody, type HostApi, invalid, nameKey, type Refusal } from "@tansuhq/sdk";
import { and, asc, count, eq, ne } from "drizzle-orm";
import { entries, sources } from "./schema.ts";

export const MAX_NAME = 100;

type Versioned = { id: number; version: number };

export type SourceStore = ReturnType<typeof sourceStore>;

/** `changed` hears of each write: a source can touch every month. */
export function sourceStore(api: Pick<HostApi, "db" | "transaction">, changed: () => void) {
  const { db } = api;
  const find = async (id: number) => (await db.select().from(sources).where(eq(sources.id, id)).limit(1))[0];

  const readValues = async (body: FormBody, except = 0) => {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name === "" || name.length > MAX_NAME) return invalid("name", "income:errors.sourceName");
    const kind = IncomeKindSchema.safeParse(body.kind);
    if (!kind.success) return invalid("kind", "income:errors.kind");
    const key = nameKey(name);
    const taken = await db
      .select({ id: sources.id })
      .from(sources)
      .where(and(eq(sources.nameKey, key), ne(sources.id, except)))
      .limit(1);
    return taken.length > 0
      ? invalid("name", "income:errors.sourceTaken")
      : { name, nameKey: key, kind: kind.data as IncomeKind };
  };

  return {
    find,

    /** Every source in creation order, with how many entries it has. */
    list: () =>
      db
        .select({
          id: sources.id,
          name: sources.name,
          kind: sources.kind,
          version: sources.version,
          entries: count(entries.id),
        })
        .from(sources)
        .leftJoin(entries, eq(entries.sourceId, sources.id))
        .groupBy(sources.id)
        .orderBy(asc(sources.id)),

    async add(body: FormBody): Promise<{ id: number } | Refusal> {
      const values = await readValues(body);
      if ("refused" in values) return values;
      const [row] = await db.insert(sources).values(values).returning({ id: sources.id });
      changed();
      return row as { id: number };
    },

    async change({ id, version }: Versioned, body: FormBody): Promise<Versioned | Refusal> {
      if (!(await find(id))) return { refused: "missing" };
      const values = await readValues(body, id);
      if ("refused" in values) return values;
      const written = await db
        .update(sources)
        .set({ ...values, version: version + 1 })
        .where(and(eq(sources.id, id), eq(sources.version, version)))
        .returning({ id: sources.id, version: sources.version });
      if (!written[0]) return { refused: "stale" };
      changed();
      return written[0];
    },

    /** Deletes a source; one with entries needs `moveTo`, the source that takes them over. */
    async remove({ id, version }: Versioned, { moveTo = null }: FormBody): Promise<{ id: number } | Refusal> {
      const source = await find(id);
      if (!source) return { refused: "missing" };
      if (source.version !== version) return { refused: "stale" };
      if (moveTo !== null && (typeof moveTo !== "number" || moveTo === id || !(await find(moveTo))))
        return invalid("moveTo", "income:errors.sourceTarget");
      if (moveTo === null) {
        const used = await db.select({ id: entries.id }).from(entries).where(eq(entries.sourceId, id)).limit(1);
        if (used.length > 0) return invalid("moveTo", "income:errors.sourceInUse");
      }
      await api.transaction(async (tx) => {
        if (moveTo !== null) await tx.update(entries).set({ sourceId: moveTo }).where(eq(entries.sourceId, id));
        await tx.delete(sources).where(eq(sources.id, id));
      });
      changed();
      return { id };
    },
  };
}
