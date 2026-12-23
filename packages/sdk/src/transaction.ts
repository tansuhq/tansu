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

/** What one transaction's calls carry: `open` until its callback settles. */
type Inside = { open: boolean };

/** The part of Node's `AsyncLocalStorage` that tells a call made inside a transaction from a concurrent one. */
export type TransactionScope = {
  run<T>(store: Inside, fn: () => T): T;
  getStore(): Inside | undefined;
};

/** `current` is the transaction open on the connection; `done` resolves once it has ended. */
type Gate = { scope: TransactionScope; current: { inside: Inside; done: Promise<void> } | null };

const queues = new WeakMap<object, Promise<unknown>>();
const gates = new WeakMap<object, Gate>();

/** As long as `busy_timeout` lets a second process wait for the database (ADR 0021). */
const HOLD_MS = 5000;

const METHODS = ["run", "all", "get", "values"] as const;
type Prepared = Record<(typeof METHODS)[number], (params?: unknown) => unknown>;

/**
 * Keeps the transactions on `db` apart from everything else on its
 * connection. A platform calls it when it opens the database:
 *
 * - a query made outside the open transaction waits until it has ended, so it
 *   neither joins it nor reads what it has not committed;
 * - a transaction started inside another one fails at once, instead of
 *   waiting forever for the outer one.
 */
export function isolateTransactions(db: Database, scope: TransactionScope): void {
  // Every query of a Drizzle database, built or raw, is prepared here. The
  // property is internal: its tests are what a Drizzle update has to pass.
  const { session } = db as unknown as { session: { prepareQuery(...args: unknown[]): Prepared } };
  const prepare = session.prepareQuery.bind(session);
  session.prepareQuery = (...args) => {
    const prepared = prepare(...args);
    for (const method of METHODS) {
      const run = prepared[method].bind(prepared);
      prepared[method] = (params) => outsideTransaction(db, () => run(params));
    }
    return prepared;
  };
  gates.set(db, { scope, current: null });
}

/**
 * Runs `fn`, which uses `db`'s connection, at once when no transaction is
 * open or the call is made inside it, and otherwise when it has ended.
 */
export function outsideTransaction<T>(db: Database, fn: () => T): T | Promise<Awaited<T>> {
  const gate = gates.get(db);
  return gate && held(gate) ? release(gate, fn) : fn();
}

const held = ({ current, scope }: Gate) => current !== null && current.inside !== scope.getStore();

async function release<T>(gate: Gate, fn: () => T): Promise<Awaited<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TransactionTimeoutError()), HOLD_MS);
  });
  try {
    // Another transaction may have begun by the time this one's end is heard of.
    while (held(gate)) await Promise.race([gate.current?.done, late]);
  } finally {
    clearTimeout(timer);
  }
  return await fn();
}

export class NestedTransactionError extends Error {
  readonly code = "nested_transaction";
  constructor() {
    super("a transaction cannot start inside another one: do both in the outer one's callback");
    this.name = "NestedTransactionError";
  }
}

/** A query waited too long for a transaction, which may itself be waiting for the query. */
export class TransactionTimeoutError extends Error {
  readonly code = "transaction_timeout";
  constructor() {
    super(`a transaction stayed open for ${HOLD_MS} ms: await only the database in its callback`);
    this.name = "TransactionTimeoutError";
  }
}

/**
 * Runs `fn` between `BEGIN IMMEDIATE` and `COMMIT` on `db`'s connection,
 * awaiting it, and rolls back when it throws. Transactions on one database
 * run one after another, never interleaved, and never nested. Other queries
 * wait for it (`isolateTransactions`): await only the database in `fn`.
 */
export async function runTransaction<T>(db: Database, fn: (tx: Database) => Promise<T>): Promise<T> {
  const gate = gates.get(db);
  if (gate?.scope.getStore()?.open) throw new NestedTransactionError();
  const inside = { open: true };
  const attempt = async (): Promise<T> => {
    await db.run(sql`BEGIN IMMEDIATE`);
    let result: T;
    try {
      result = await fn(db);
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
  const run = async (): Promise<T> => {
    if (!gate) return attempt();
    let end = () => {};
    const done = new Promise<void>((resolve) => {
      end = resolve;
    });
    gate.current = { inside, done };
    try {
      return await gate.scope.run(inside, attempt);
    } finally {
      gate.current = null;
      end();
    }
  };
  const result = (queues.get(db) ?? Promise.resolve()).then(run, run);
  queues.set(
    db,
    result.catch(() => undefined),
  );
  return result;
}
