import type { InstrumentRef, PriceHistory, PriorityClient } from "@tansuhq/contracts";
import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import plugin from "../src/index.ts";

/** What the fake Yahoo knows of a symbol; a null close is a bar it has not filled in. */
export type Quote = {
  currency: string;
  closes: [date: string, close: number | null][];
  /** The metadata's latest price, and when it was made. */
  latest?: [at: string, price: number];
  gmtoffset?: number;
  /** The time of day of a bar, in UTC. */
  opens?: string;
};

const seconds = (at: string) => Date.parse(at) / 1000;
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** An answer in the shape of Yahoo's chart endpoint. */
export function chartOf(quote: Quote, from = 0, to = Number.POSITIVE_INFINITY) {
  const bars = quote.closes
    .map(([date, close]) => [seconds(`${date}T${quote.opens ?? "07:00:00Z"}`), close] as const)
    .filter(([at]) => at >= from && at <= to);
  const [at, price] = quote.latest ?? [];
  const meta = {
    currency: quote.currency,
    gmtoffset: quote.gmtoffset ?? 7200,
    ...(at && { regularMarketTime: seconds(at), regularMarketPrice: price }),
  };
  const series = bars.length > 0 ? { timestamp: bars.map(([time]) => time) } : {};
  const close = bars.length > 0 ? { close: bars.map(([, value]) => value) } : {};
  return { chart: { result: [{ meta, ...series, indicators: { quote: [close] } }], error: null } };
}

export type FakeYahoo = {
  quotes: Record<string, Quote>;
  asked: { symbol: string; url: URL }[];
  /** Answers instead of Yahoo, when set. */
  instead?: ((symbol: string) => Response | undefined) | undefined;
  symbols(): string[];
  fetch: typeof fetch;
};
/** A Yahoo that answers from `quotes` and remembers what it was asked. */
export function fakeYahoo(quotes: Record<string, Quote>): FakeYahoo {
  const asked: FakeYahoo["asked"] = [];
  const yahoo: FakeYahoo = {
    quotes,
    asked,
    symbols: () => asked.map(({ symbol }) => symbol),
    fetch: (async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const symbol = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      asked.push({ symbol, url });
      const other = yahoo.instead?.(symbol);
      if (other) return other;
      const quote = yahoo.quotes[symbol];
      const { period1, period2 } = Object.fromEntries(url.searchParams);
      if (!quote) return json({ chart: { result: null, error: { code: "Not Found" } } }, 404);
      return json(chartOf(quote, Number(period1), Number(period2)));
    }) as typeof fetch,
  };
  return yahoo;
}

export const down = () => {
  throw new TypeError("fetch failed");
};

export const start = (yahoo: FakeYahoo, more: Partial<Parameters<typeof createHarness>[0]> = {}) =>
  createHarness({
    dir: new URL("..", import.meta.url).pathname,
    plugin,
    now: "2030-07-15T20:00:00Z",
    config: { enabled: true },
    fetch: yahoo.fetch,
    ...more,
  });

export const client = (harness: Harness) => harness.provided("price-history@1") as PriorityClient<PriceHistory>;
/** Everything the plugin answers about an instrument, as `date close` lines; null when it does not know it. */
export const history = async (harness: Harness, instrument: InstrumentRef, from = "2030-01-01", to = "2030-12-31") =>
  (await client(harness).history({ instrument, from, to }))?.result.closes.map(
    ({ date, close }) => `${date} ${close}`,
  ) ?? null;
