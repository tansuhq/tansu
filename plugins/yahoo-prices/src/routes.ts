import { type HostApi, readBody, refuse } from "@tansuhq/sdk";
import { and, asc, eq, lte, max } from "drizzle-orm";
import type { PriceCache } from "./cache.ts";
import { closes, instruments } from "./schema.ts";

/** What the page says of an instrument: how Yahoo last answered about it. */
const statusOf = ({ triedAt, problem }: { triedAt: string | null; problem: string | null }) =>
  problem ?? (triedAt === null ? "waiting" : "fresh");

/** GET /cached: each instrument with its last close. POST /refresh: asks Yahoo now. */
export const cacheRoutes =
  (
    { db, clock, instance }: Pick<HostApi, "db" | "clock" | "instance">,
    cache: PriceCache,
  ): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    app.get("/cached", async (c) => {
      const last = db
        .select({ id: closes.instrumentId, date: max(closes.date).as("last_date") })
        .from(closes)
        .where(lte(closes.date, clock.today()))
        .groupBy(closes.instrumentId)
        .as("last");
      const found = await db
        .select({ row: instruments, date: closes.date, close: closes.close })
        .from(instruments)
        .leftJoin(last, eq(last.id, instruments.id))
        .leftJoin(closes, and(eq(closes.instrumentId, last.id), eq(closes.date, last.date)))
        .orderBy(asc(instruments.symbol), asc(instruments.id));
      const { timeZone } = instance;
      // The Swedish locale writes a day as YYYY-MM-DD.
      const day = (at: string | null) => at && new Date(at).toLocaleDateString("sv-SE", { timeZone });
      return c.json({
        rows: found.map(({ row, date, close }) => ({
          id: row.id,
          symbol: row.symbol,
          exchange: row.exchange,
          yahooSymbol: row.yahooSymbol,
          date,
          close,
          currency: row.currency,
          updatedOn: day(row.asOf),
          status: statusOf(row),
        })),
      });
    });

    app.post("/refresh", async (c) => {
      const no = (key: string) => refuse(c, { refused: "invalid", fields: { which: `yahoo-prices:errors.${key}` } });
      const { which } = await readBody(c);
      if (which !== "all" && which !== "problems") return no("which");
      if (!cache.enabled()) return no("off");
      const result = await cache.refresh(which);
      return result.failed > 0 && result.updated + result.unknown === 0 ? no("noAnswer") : c.json(result);
    });
  };
