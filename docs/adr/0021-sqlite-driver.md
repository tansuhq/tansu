# 0021. SQLite driver: `node:sqlite` under Drizzle 1.0

- Status: accepted
- Source: spike S1
- Date: 2026-12-15

## Context

The core needs a SQLite driver under Drizzle ([ADR 0006](0006-storage.md)) that works in a multi-arch image (amd64 and arm64) and keeps D1 parity for a later Cloudflare target ([ADR 0001](0001-runtime.md)). The candidates are Node's built-in `node:sqlite` and `better-sqlite3`, the long-standing native driver.

## Evidence

Measured on 2026-12-15 in a 4-vCPU x86-64 container (Xeon, 2.1 GHz).

**Versions and packaging**

| | `node:sqlite` | `better-sqlite3` |
|---|---|---|
| Version | built into Node 26.15.0 (LTS, released 2026-12-07) | 13.2.0 (2026-11-14), `engines.node >= 22` |
| Stability | 1.2, release candidate, in the Node 26 docs; no `ExperimentalWarning` at load | stable |
| Bundled SQLite | 3.54.1 | 3.54.1 |
| Install | nothing to install | 3 packages, 27 MB on disk: N-API prebuilds for 8 targets inside the tarball (linux and linuxmusl, x64 and arm64, darwin, win32; 2.0–2.5 MB each) plus the 9.9 MB SQLite amalgamation; no install script |
| arm64 | same binary as Node | `linux-arm64.node` and `linuxmusl-arm64.node` prebuilt: no compile step |
| Drizzle support | `drizzle-orm/node-sqlite`, only in 1.0 (rc.6, 2026-11-20); absent from the latest stable, 0.45.4 | in 0.45.4 and in 1.0 |

In Drizzle 1.0 the `node-sqlite`, `better-sqlite3` and `d1` drivers all extend the same `SQLiteAsyncDatabase` class: code written against it runs on any of the three.

**Throughput** (100,000 synthetic rows, WAL, `synchronous = NORMAL`, three runs, milliseconds)

| | `node:sqlite` | `better-sqlite3` |
|---|---|---|
| Raw insert, one prepared statement, one transaction | 74–101 | 108–162 |
| Raw `GROUP BY month` over 60 months | 25–41 | 24–35 |
| Drizzle insert, 500-row batches, one transaction | 178–230 | 171–254 |
| Drizzle `GROUP BY month` with `sum()` | 29–38 | 23–36 |
| `VACUUM INTO` | 11–15 | 10–12 |

Both drivers returned identical sums. At household scale (tens of thousands of rows) neither is a bottleneck.

**Behaviour that matters for Tansu**

- An integer above 2^53 (`SELECT 9007199254740993`): `node:sqlite` throws `ERR_OUT_OF_RANGE`; `better-sqlite3` returns `9007199254740992`, silently rounded, unless `safeIntegers` is turned on.
- Under `node --permission` without `--allow-addons`: `better-sqlite3` fails to load (`ERR_DLOPEN_DISABLED`); `node:sqlite` works.
- `VACUUM INTO` refuses to overwrite an existing file (`output file already exists`) on both: the backup code must write to a new name.

<details>
<summary>Benchmark script (Node 26, <code>npm i drizzle-orm@1.0.0-rc.6 better-sqlite3@13.2.0</code>)</summary>

```js
import { DatabaseSync } from "node:sqlite";
import { rmSync } from "node:fs";
import Database from "better-sqlite3";
import { drizzle as dzNode } from "drizzle-orm/node-sqlite";
import { drizzle as dzBetter } from "drizzle-orm/better-sqlite3";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { sql, sum } from "drizzle-orm";

const N = Number(process.argv[2] ?? 100_000);
const tx = sqliteTable("demo_tx", {
  id: integer("id").primaryKey(),
  month: text("month").notNull(),
  category: text("category").notNull(),
  amount: integer("amount").notNull(),
});
const DDL = "CREATE TABLE demo_tx (id INTEGER PRIMARY KEY, month TEXT NOT NULL, category TEXT NOT NULL, amount INTEGER NOT NULL)";
const row = (i) => ({ month: `20${String(10 + (i % 15)).padStart(2, "0")}-${String((i % 12) + 1).padStart(2, "0")}`, category: `c${i % 9}`, amount: (i * 7919) % 50_000 });
const ms = (t) => (performance.now() - t).toFixed(0);

function open(kind, file) {
  for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
  const raw = kind === "node" ? new DatabaseSync(file) : new Database(file);
  raw.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
  raw.exec(DDL);
  return raw;
}

async function run(kind) {
  const out = { driver: kind };
  let db = open(kind, `./${kind}-raw.sqlite`);
  let t = performance.now();
  const ins = db.prepare("INSERT INTO demo_tx (month, category, amount) VALUES (?, ?, ?)");
  db.exec("BEGIN");
  for (let i = 0; i < N; i++) { const r = row(i); ins.run(r.month, r.category, r.amount); }
  db.exec("COMMIT");
  out.rawInsertMs = ms(t);
  t = performance.now();
  const agg = db.prepare("SELECT month, SUM(amount) s FROM demo_tx GROUP BY month ORDER BY month").all();
  out.rawGroupByMs = ms(t);
  rmSync(`./${kind}-backup.sqlite`, { force: true });
  t = performance.now();
  db.exec(`VACUUM INTO './${kind}-backup.sqlite'`);
  out.vacuumIntoMs = ms(t);
  db.close();

  db = open(kind, `./${kind}-dz.sqlite`);
  const dz = kind === "node" ? dzNode({ client: db }) : dzBetter({ client: db });
  t = performance.now();
  await dz.transaction(async (trx) => {
    for (let i = 0; i < N; i += 500) {
      const batch = [];
      for (let j = i; j < Math.min(N, i + 500); j++) batch.push(row(j));
      await trx.insert(tx).values(batch);
    }
  });
  out.drizzleInsertMs = ms(t);
  t = performance.now();
  const rows = await dz.select({ month: tx.month, total: sum(tx.amount).mapWith(Number) }).from(tx).groupBy(tx.month).orderBy(tx.month);
  out.drizzleGroupByMs = ms(t);
  out.drizzleSumsMatch = rows.length === agg.length && rows.every((r, i) => r.total === Number(agg[i].s));
  try {
    const big = await dz.get(sql`SELECT 9007199254740993 AS v`);
    out.bigIntOver2e53 = typeof big?.v === "bigint" ? "bigint" : `returned ${String(big?.v)}`;
  } catch (e) {
    out.bigIntOver2e53 = `throws ${e.cause?.code ?? e.message}`;
  }
  db.close();
  return out;
}

for (const kind of ["node", "better"]) console.log(JSON.stringify(await run(kind)));
```

</details>

## Decision

- **`node:sqlite`, under Drizzle 1.0**, pinned to an exact release candidate (`1.0.0-rc.6` today) until 1.0.0 is stable, then to exact stable versions as usual.
- The driver is opened only in `packages/adapter-node`; the core sees Drizzle's `SQLiteAsyncDatabase`. Switching to `better-sqlite3` is a change to that one module.
- The connection sets `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON` and a busy timeout at open.

Why, given that performance is a wash:

1. **No native code in the image.** Nothing to vet per architecture, nothing in the 27 MB package that the image does not need, and the Raspberry Pi gets the same SQLite as every other machine.
2. **The server can refuse native addons outright.** With no addon in the core, a later `node --permission` profile without `--allow-addons` blocks native code from every plugin as well ([ADR 0004](0004-trust-model.md)). With `better-sqlite3` the core itself would need the flag.
3. **Overflow throws instead of rounding**, which is what [ADR 0019](0019-money-and-time.md) wants for money.
4. **D1 parity is the same** for both drivers under Drizzle 1.0, so it does not decide.

## Alternatives rejected

- **`better-sqlite3` with Drizzle 0.45 stable.** The conservative choice: mature driver, stable ORM. It loses points 1–3 above, and moving from Drizzle 0.45 to 1.0 later is a migration of every query. It stays the fallback.
- **`better-sqlite3` with Drizzle 1.0.** Same RC exposure as the decision, without its benefits.

## Consequences

- Two release-candidate dependencies at the bottom of the stack: `node:sqlite` (stability 1.2) and Drizzle 1.0. Recorded in [accepted-risks.md](../architecture/accepted-risks.md#ar-2-the-database-layer-rests-on-two-release-candidates), with the trigger that sends us to the fallback.
- Upgrading SQLite means upgrading Node; the Node LTS line already sets the update rhythm.
- The backup code writes each snapshot to a fresh file name, because `VACUUM INTO` will not overwrite.
