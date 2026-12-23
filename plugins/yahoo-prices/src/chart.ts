import { type IsoDate, type PricePoint, PriceSeriesSchema } from "@tansuhq/contracts";
import type { HttpFetch } from "@tansuhq/sdk";
import { z } from "zod";

// Yahoo Finance's chart endpoint: unofficial, undocumented and changed
// without notice. Everything it says is checked here (rule 28).

const BASE = "https://query1.finance.yahoo.com/v8/finance/chart/";
const TIMEOUT_MS = 8_000;

const Numbers = z.array(z.number().nullable());
const ChartSchema = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          meta: z.object({
            currency: z.string(),
            /** Seconds the exchange is ahead of UTC. */
            gmtoffset: z.number().default(0),
            regularMarketPrice: z.number().optional(),
            regularMarketTime: z.number().optional(),
          }),
          // Both absent when the period has no trading day.
          timestamp: z.array(z.number()).default([]),
          indicators: z.object({ quote: z.array(z.object({ close: Numbers.default([]) })) }),
        }),
      )
      .nullable(),
  }),
});

export type Chart = { currency: string; closes: PricePoint[] };

/** Currencies Yahoo quotes in their hundredth, by its own name for it. */
const HUNDREDTHS: Readonly<Record<string, string>> = { GBp: "GBP", GBX: "GBP", ILA: "ILS", ZAc: "ZAR", ZAC: "ZAR" };

/** The response is not what this plugin knows how to read, or no response at all. */
export class YahooError extends Error {
  /** True when Yahoo asks to be left alone for a while. */
  readonly tooMany: boolean;
  constructor(message: string, tooMany = false) {
    super(message);
    this.name = "YahooError";
    this.tooMany = tooMany;
  }
}

/** Yahoo's bars are 32-bit floats: 123.46 comes as 123.45999908447266, and means seven digits. */
const tidy = (value: number) => (Math.fround(value) === value ? Number(value.toPrecision(7)) : value);

/**
 * A response as daily closes, ascending. The last one of a day counts. The
 * bar of the latest session often has no close for hours after the exchange
 * shuts, while the metadata already has its price: that fills the gap.
 */
export function readChart(json: unknown): Chart | null {
  const parsed = ChartSchema.safeParse(json);
  if (!parsed.success) throw new YahooError("an answer in an unknown shape");
  const [result] = parsed.data.chart.result ?? [];
  if (!result) return null;
  const { meta, timestamp, indicators } = result;
  const hundredth = HUNDREDTHS[meta.currency];
  const currency = hundredth ?? meta.currency;
  if (!PriceSeriesSchema.shape.currency.safeParse(currency).success) throw new YahooError("an unknown currency");

  const byDate = new Map<IsoDate, number>();
  const record = (seconds: number, price: number | null | undefined, only?: "if missing") => {
    if (price == null || !(price > 0)) return;
    // The exchange's own day: Sydney opens while it is still yesterday in UTC.
    const date = new Date((seconds + meta.gmtoffset) * 1000).toISOString().slice(0, 10);
    if (only && byDate.has(date)) return;
    byDate.set(date, hundredth ? Number((tidy(price) / 100).toPrecision(12)) : tidy(price));
  };
  const bars = indicators.quote[0]?.close ?? [];
  for (const [i, seconds] of timestamp.entries()) record(seconds, bars[i]);
  if (meta.regularMarketTime !== undefined) record(meta.regularMarketTime, meta.regularMarketPrice, "if missing");
  return {
    currency,
    closes: [...byDate].map(([date, close]) => ({ date, close })).sort((a, b) => (a.date < b.date ? -1 : 1)),
  };
}

/**
 * Yahoo's daily closes for a symbol from a day on, or from its first; null
 * when it does not know the symbol. It asks by `period1` and `period2`, never
 * by `range`: for a long range Yahoo answers with weekly closes and says
 * nothing of it.
 */
export async function fetchChart(
  fetch: HttpFetch,
  symbol: string,
  { from, now }: { from: IsoDate | null; now: Date },
): Promise<Chart | null> {
  const url = new URL(BASE + encodeURIComponent(symbol));
  url.searchParams.set("interval", "1d");
  url.searchParams.set("period1", String(from === null ? 0 : Date.parse(from) / 1000));
  url.searchParams.set("period2", String(Math.floor(now.getTime() / 1000)));
  const response = await fetch(url, { headers: { accept: "application/json" }, timeoutMs: TIMEOUT_MS });
  if (response.status === 404) return null;
  if (!response.ok) throw new YahooError(`status ${response.status}`, response.status === 429);
  return readChart(await response.json());
}
