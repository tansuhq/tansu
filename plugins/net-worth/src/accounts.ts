import { type AssetClass, AssetClassSchema, isLiquidClass } from "@tansuhq/contracts";
import { type FormBody, type HostApi, invalid, nameKey, type Refusal } from "@tansuhq/sdk";
import { and, asc, count, eq, ne } from "drizzle-orm";
import { isMonth } from "./balances.ts";
import { accounts, balances } from "./schema.ts";

export const MAX_NAME = 100;

type Versioned = { id: number; version: number };

export type AccountStore = ReturnType<typeof accountStore>;

/** `changed` hears of each write: an account touches every month it has. */
export function accountStore(api: Pick<HostApi, "db" | "transaction">, changed: () => void) {
  const { db } = api;
  const find = async (id: number) => (await db.select().from(accounts).where(eq(accounts.id, id)).limit(1))[0];

  const readValues = async (body: FormBody, except = 0) => {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name === "" || name.length > MAX_NAME) return invalid("name", "net-worth:errors.accountName");
    const known = AssetClassSchema.safeParse(body.class);
    if (!known.success) return invalid("class", "net-worth:errors.class");
    const assetClass: AssetClass = known.data;
    const { liquid = isLiquidClass(assetClass), elsewhereFrom = null } = body;
    if (typeof liquid !== "boolean") return invalid("liquid", "net-worth:errors.liquid");
    if (elsewhereFrom !== null && !isMonth(elsewhereFrom))
      return invalid("elsewhereFrom", "net-worth:errors.elsewhere");
    const key = nameKey(name);
    const taken = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.nameKey, key), ne(accounts.id, except)))
      .limit(1);
    return taken.length > 0
      ? invalid("name", "net-worth:errors.accountTaken")
      : { name, nameKey: key, class: assetClass, liquid, elsewhereFrom };
  };

  return {
    find,

    /** Every account in creation order, with how many balances it has. */
    list: () =>
      db
        .select({
          id: accounts.id,
          name: accounts.name,
          class: accounts.class,
          liquid: accounts.liquid,
          elsewhereFrom: accounts.elsewhereFrom,
          version: accounts.version,
          balances: count(balances.id),
        })
        .from(accounts)
        .leftJoin(balances, eq(balances.accountId, accounts.id))
        .groupBy(accounts.id)
        .orderBy(asc(accounts.id)),

    async add(body: FormBody): Promise<{ id: number } | Refusal> {
      const values = await readValues(body);
      if ("refused" in values) return values;
      const [row] = await db.insert(accounts).values(values).returning({ id: accounts.id });
      changed();
      return row as { id: number };
    },

    async change({ id, version }: Versioned, body: FormBody): Promise<Versioned | Refusal> {
      if (!(await find(id))) return { refused: "missing" };
      const values = await readValues(body, id);
      if ("refused" in values) return values;
      const written = await db
        .update(accounts)
        .set({ ...values, version: version + 1 })
        .where(and(eq(accounts.id, id), eq(accounts.version, version)))
        .returning({ id: accounts.id, version: accounts.version });
      if (!written[0]) return { refused: "stale" };
      changed();
      return written[0];
    },

    /**
     * Deletes an account; one with balances only when `withBalances` says
     * they go too. They have no other account to move to: two balances of
     * one month do not add up.
     */
    async remove({ id, version }: Versioned, { withBalances }: FormBody): Promise<{ id: number } | Refusal> {
      const account = await find(id);
      if (!account) return { refused: "missing" };
      if (account.version !== version) return { refused: "stale" };
      if (withBalances !== true) {
        const used = await db.select({ id: balances.id }).from(balances).where(eq(balances.accountId, id)).limit(1);
        if (used.length > 0) return invalid("withBalances", "net-worth:errors.accountInUse");
      }
      await api.transaction(async (tx) => {
        await tx.delete(balances).where(eq(balances.accountId, id));
        await tx.delete(accounts).where(eq(accounts.id, id));
      });
      changed();
      return { id };
    },
  };
}
