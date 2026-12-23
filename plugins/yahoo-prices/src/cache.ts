import type { InstrumentRef, IsoDate, PricePoint } from "@tansuhq/contracts";
import { chunks, type HostApi } from "@tansuhq/sdk";
import { and, asc, eq, gte, isNotNull, isNull, sql } from "drizzle-orm";
import { type Chart, fetchChart, YahooError } from "./chart.ts";
import { closes, instruments } from "./schema.ts";
import { yahooSymbol } from "./symbol.ts";

const DAY = 24 * 60 * 60 * 1000;
/** Days asked for again on each fetch: Yahoo fills in and corrects its latest closes. */
const OVERLAP_DAYS = 7;
/** How long a plugin's question does not ask Yahoo again after it did not answer one. */
const RETRY_MS = 60 * 60 * 1000;
/** An instrument no plugin asked about for this long is no longer refreshed. */
const FORGOTTEN_DAYS = 30;
/** Failures in a row after which a refresh gives up: Yahoo is not there. */
const PATIENCE = 3;
/** A settled close that moved more than this was restated, as after a split: the whole history is. */
const RESTATED = 0.02;

export type Cached = typeof instruments.$inferSelect;
export type Outcome = { months: string[]; problem: Cached["problem"]; tooMany: boolean };

type Api = Pick<HostApi, "db" | "transaction" | "clock" | "config" | "http" | "logger">;
/** How a refresh went, in instruments. */
export type Refresh = { updated: number; unknown: number; failed: number; skipped: number; months: string[] };
export type PriceCache = ReturnType<typeof priceCache>;

/** `changed` hears the months whose closes a fetch changed. */
export function priceCache(api: Api, changed: (months: string[]) => void) {
  const { db, clock, logger } = api;
  /** Off until an admin turns it on: Yahoo's terms refuse automated access without its permission. */
  const enabled = () => api.config.enabled === true;

  const find = async ({ symbol, exchange }: InstrumentRef): Promise<Cached | undefined> => {
    const market = exchange === undefined ? isNull(instruments.exchange) : eq(instruments.exchange, exchange);
    const same = and(eq(instruments.symbol, symbol), market);
    return (await db.select().from(instruments).where(same).limit(1))[0];
  };
  const known = async (id: number, from: IsoDate): Promise<PricePoint[]> =>
    db
      .select({ date: closes.date, close: closes.close })
      .from(closes)
      .where(and(eq(closes.instrumentId, id), gte(closes.date, from)))
      .orderBy(asc(closes.date));

  /** The closes since the overlap, or all of them when Yahoo restated the old ones. */
  async function ask({ yahooSymbol: symbol, currency }: Cached, stored: readonly PricePoint[]) {
    const now = clock.now();
    const all = () => fetchChart(api.http.fetch, symbol, { from: null, now });
    const last = stored.at(-1);
    if (!last) return { chart: await all(), whole: true };
    const from = new Date(Date.parse(last.date) - OVERLAP_DAYS * DAY).toISOString().slice(0, 10);
    const chart = await fetchChart(api.http.fetch, symbol, { from, now });
    const before = new Map(stored.map(({ date, close }) => [date, close]));
    // The last close may have been taken while the exchange was open.
    const moved = chart?.closes.some(({ date, close }) => {
      const old = before.get(date);
      return date < last.date && old !== undefined && Math.abs(close / old - 1) > RESTATED;
    });
    // In another currency the old closes would be wrong.
    if (!moved && (chart === null || chart.currency === currency)) return { chart, whole: false };
    const restated = await all();
    if (!restated?.closes.length) throw new YahooError("no history after a restated close");
    return { chart: restated, whole: true };
  }

  /** Writes what changed, and says in which months. */
  const store = (row: Cached, chart: Chart, stored: readonly PricePoint[], whole: boolean) =>
    api.transaction(async (tx) => {
      const before = new Map(stored.map(({ date, close }) => [date, close]));
      const written = chart.closes.filter(({ date, close }) => before.get(date) !== close);
      const kept = new Set(chart.closes.map(({ date }) => date));
      const gone = whole ? stored.filter(({ date }) => !kept.has(date)) : [];
      if (whole) await tx.delete(closes).where(eq(closes.instrumentId, row.id));
      for (const chunk of chunks((whole ? chart.closes : written).map((each) => ({ ...each, instrumentId: row.id }))))
        await tx
          .insert(closes)
          .values(chunk)
          .onConflictDoUpdate({ target: [closes.instrumentId, closes.date], set: { close: sql`excluded.close` } });
      const at = clock.now().toISOString();
      await tx
        .update(instruments)
        .set({ currency: chart.currency, triedAt: at, asOf: at, problem: null })
        .where(eq(instruments.id, row.id));
      const touched = row.currency === chart.currency ? [...written, ...gone] : [...stored, ...chart.closes];
      return [...new Set(touched.map(({ date }) => date.slice(0, 7)))].sort();
    });

  /** Asks Yahoo about one instrument. What it knew stays when Yahoo does not answer. */
  async function fetchOne(row: Cached): Promise<Outcome> {
    let failure: unknown;
    try {
      const stored = await known(row.id, "");
      const { chart, whole } = await ask(row, stored);
      if (chart) {
        const months = await store(row, chart, stored, whole);
        return { months, problem: null, tooMany: false };
      }
    } catch (error) {
      failure = error;
      logger.warn("Yahoo did not answer", { symbol: row.yahooSymbol, error: String(error) });
    }
    const problem = failure === undefined ? "unknown" : "failed";
    await db.update(instruments).set({ triedAt: clock.now().toISOString(), problem }).where(eq(instruments.id, row.id));
    return { months: [], problem, tooMany: failure instanceof YahooError && failure.tooMany };
  }

  // Blocks of one page ask the same thing at once: Yahoo hears it once.
  const running = new Map<number, Promise<Outcome>>();
  const update = (row: Cached): Promise<Outcome> => {
    const current = running.get(row.id) ?? fetchOne(row).finally(() => running.delete(row.id));
    running.set(row.id, current);
    return current;
  };

  /** Notes that a plugin wants an instrument's prices; undefined when Yahoo cannot have it, or may not be asked. */
  async function wanted(ref: InstrumentRef): Promise<Cached | undefined> {
    const [row, today] = [await find(ref), clock.today()];
    if (row) {
      if (row.askedOn !== today) await db.update(instruments).set({ askedOn: today }).where(eq(instruments.id, row.id));
      return row;
    }
    const symbol = yahooSymbol(ref);
    if (symbol === null || !enabled()) return undefined;
    const { exchange = null } = ref;
    await db
      .insert(instruments)
      .values({ symbol: ref.symbol, exchange, yahooSymbol: symbol, askedOn: today })
      // Another question may have come first.
      .onConflictDoNothing();
    return find(ref);
  }

  return {
    enabled,
    known,

    /**
     * What the cache has for an instrument, asking Yahoo first if it never
     * answered; null when it does not know it. After a failure it throws, and
     * asks again only an hour later.
     */
    async read(ref: InstrumentRef): Promise<Cached | null> {
      const row = await wanted(ref);
      if (!row) return null;
      if (row.asOf !== null) return row;
      const waiting = row.triedAt !== null && clock.now().getTime() - Date.parse(row.triedAt) < RETRY_MS;
      if (!enabled()) return null;
      // Whoever starts a fetch tells of it, once.
      const mine = !running.has(row.id);
      const { problem, months } = waiting ? { problem: row.problem, months: [] } : await update(row);
      if (mine && months.length > 0) changed(months);
      if (problem === "failed") throw new YahooError(`no answer about ${row.yahooSymbol} yet`);
      return problem === "unknown" ? null : ((await find(ref)) ?? null);
    },

    /**
     * Asks Yahoo again, one instrument at a time, about those plugins still
     * ask for: all, or only those it did not answer last time. One that fails
     * does not stop the others, unless Yahoo wants a pause or is not there.
     */
    async refresh(which: "all" | "problems", signal?: AbortSignal): Promise<Refresh> {
      const since = new Date(Date.parse(clock.today()) - FORGOTTEN_DAYS * DAY).toISOString().slice(0, 10);
      const rows = await db
        .select()
        .from(instruments)
        .where(and(gte(instruments.askedOn, since), which === "all" ? undefined : isNotNull(instruments.problem)))
        .orderBy(asc(instruments.id));
      const result: Refresh = { updated: 0, unknown: 0, failed: 0, skipped: 0, months: [] };
      const months = new Set<string>();
      let inARow = 0;
      let stop = false;
      for (const row of rows) {
        if (stop || signal?.aborted || !enabled()) {
          result.skipped++;
          continue;
        }
        const outcome = await update(row);
        for (const month of outcome.months) months.add(month);
        result[outcome.problem ?? "updated"]++;
        inARow = outcome.problem === "failed" ? inARow + 1 : 0;
        stop = outcome.tooMany || inARow === PATIENCE;
      }
      result.months = [...months].sort();
      if (months.size > 0) changed(result.months);
      return result;
    },
  };
}
