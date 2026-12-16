import { sql } from "drizzle-orm";
import type { Database } from "./database.ts";

// Drizzle's `db.transaction(async (tx) => …)` is not one on a synchronous
// SQLite driver such as node:sqlite: it commits as soon as the callback
// returns its promise, so the writes after the first `await` run outside it
// and a throw rolls nothing back (#105). Use `transaction` instead.

const queues = new WeakMap<object, Promise<unknown>>();

/**
 * Runs `fn` between `BEGIN IMMEDIATE` and `COMMIT` on `db`'s connection,
 * awaiting it, and rolls back when it throws. Transactions on one database
 * run one after another, never interleaved. Do not nest them: the inner call
 * waits for the outer one, which waits for it. A query outside `fn` that
 * runs while it awaits shares the connection and so joins the transaction.
 */
export function transaction<T>(db: Database, fn: (tx: Database) => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    await db.run(sql`BEGIN IMMEDIATE`);
    let result: T;
    try {
      result = await fn(db);
    } catch (error) {
      // SQLite may have rolled back already (a constraint with ON CONFLICT
      // ROLLBACK, a full disk); then there is nothing left to undo.
      await Promise.resolve(db.run(sql`ROLLBACK`)).catch(() => undefined);
      throw error;
    }
    await db.run(sql`COMMIT`);
    return result;
  };
  const result = (queues.get(db) ?? Promise.resolve()).then(run, run);
  queues.set(
    db,
    result.catch(() => undefined),
  );
  return result;
}
