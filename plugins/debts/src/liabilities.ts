import { LiabilityKindSchema } from "@tansuhq/contracts";
import { type FormBody, type HostApi, invalid, nameKey, type Refusal } from "@tansuhq/sdk";
import { and, asc, eq, ne } from "drizzle-orm";
import { liabilities } from "./schema.ts";
import { NO_TERMS, readTerms } from "./terms.ts";

export const MAX_NAME = 100;

type Versioned = { id: number; version: number };

export type LiabilityStore = ReturnType<typeof liabilityStore>;

export function liabilityStore({ db }: Pick<HostApi, "db">) {
  const find = async (id: number) => (await db.select().from(liabilities).where(eq(liabilities.id, id)).limit(1))[0];

  const readValues = async (body: FormBody, except = 0) => {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name === "" || name.length > MAX_NAME) return invalid("name", "debts:errors.name");
    const kind = LiabilityKindSchema.safeParse(body.kind);
    if (!kind.success) return invalid("kind", "debts:errors.kind");
    const terms = readTerms(body);
    if (terms && "wrong" in terms) {
      const message = (field: string) => `debts:errors.${body[field] == null ? "terms" : field}`;
      return {
        refused: "invalid",
        fields: Object.fromEntries(terms.wrong.map((field) => [field, message(field)])),
      } satisfies Refusal;
    }
    const key = nameKey(name);
    const taken = await db
      .select({ id: liabilities.id })
      .from(liabilities)
      .where(and(eq(liabilities.nameKey, key), ne(liabilities.id, except)))
      .limit(1);
    return taken.length > 0
      ? invalid("name", "debts:errors.taken")
      : { name, nameKey: key, kind: kind.data, ...(terms ?? NO_TERMS) };
  };

  return {
    /** Every liability in creation order. */
    list: () => db.select().from(liabilities).orderBy(asc(liabilities.id)),

    async add(body: FormBody): Promise<{ id: number } | Refusal> {
      const values = await readValues(body);
      if ("refused" in values) return values;
      const [row] = await db.insert(liabilities).values(values).returning({ id: liabilities.id });
      return row as { id: number };
    },

    async change({ id, version }: Versioned, body: FormBody): Promise<Versioned | Refusal> {
      if (!(await find(id))) return { refused: "missing" };
      const values = await readValues(body, id);
      if ("refused" in values) return values;
      const written = await db
        .update(liabilities)
        .set({ ...values, version: version + 1 })
        .where(and(eq(liabilities.id, id), eq(liabilities.version, version)))
        .returning({ id: liabilities.id, version: liabilities.version });
      return written[0] ?? { refused: "stale" };
    },

    async remove({ id, version }: Versioned): Promise<{ id: number } | Refusal> {
      if (!(await find(id))) return { refused: "missing" };
      const removed = await db
        .delete(liabilities)
        .where(and(eq(liabilities.id, id), eq(liabilities.version, version)))
        .returning({ id: liabilities.id });
      return removed[0] ?? { refused: "stale" };
    },
  };
}
