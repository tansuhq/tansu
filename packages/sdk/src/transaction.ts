import { sql } from "drizzle-orm";
import type { HostApi } from "./host-api.ts";

// What `api.transaction` runs, in the core and in the test harness. Plugins
// call `api.transaction`; these exports are for hosts.
//
// Drizzle's `db.transaction(async (tx) => …)` is not a transaction on a
// synchronous SQLite driver such as node:sqlite: it commits as soon as the
// callback returns its promise, so the writes after the first `await` run
// outside it and a throw rolls nothing back (#105, rule 33).

type Database = HostApi["db"];

/** The part of Node's `AsyncLocalStorage` that tells a call made inside a transaction from a concurrent one. */
export type TransactionScope = {
  run<T>(store: { open: boolean }, fn: () => T): T;
  getStore(): { open: boolean } | undefined;
};

const queues = new WeakMap<object, Promise<unknown>>();
const scopes = new WeakMap<object, TransactionScope>();

/**
 * Makes a transaction started inside another one on `db` fail at once. A
 * platform calls it when it opens the database; without it the inner call
 * waits forever for the outer one.
 */
export function detectNestedTransactions(db: Database, scope: TransactionScope): void {
  scopes.set(db, scope);
}

export class NestedTransactionError extends Error {
  readonly code = "nested_transaction";
  constructor() {
    super("a transaction cannot start inside another one: do both in the outer one's callback");
    this.name = "NestedTransactionError";
  }
}

/**
 * Runs `fn` between `BEGIN IMMEDIATE` and `COMMIT` on `db`'s connection,
 * awaiting it, and rolls back when it throws. Transactions on one database
 * run one after another, never interleaved, and never nested. A query outside
 * `fn` that runs while it awaits shares the connection and so joins the
 * transaction: await only the database in `fn`.
 */
export async function runTransaction<T>(db: Database, fn: (tx: Database) => Promise<T>): Promise<T> {
  const scope = scopes.get(db);
  if (scope?.getStore()?.open) throw new NestedTransactionError();
  const inside = { open: true };
  const run = async (): Promise<T> => {
    await db.run(sql`BEGIN IMMEDIATE`);
    let result: T;
    try {
      result = await (scope ? scope.run(inside, () => fn(db)) : fn(db));
    } catch (error) {
      // SQLite may have rolled back already (a constraint with ON CONFLICT
      // ROLLBACK, a full disk); then there is nothing left to undo.
      await Promise.resolve(db.run(sql`ROLLBACK`)).catch(() => undefined);
      throw error;
    } finally {
      // Work `fn` started and did not await may outlive the transaction.
      inside.open = false;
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
