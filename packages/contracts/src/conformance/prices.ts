import type { PriorityClient } from "../define.ts";
import type { InstrumentRef, PriceHistory, PricePoint } from "../investments.ts";
import type { IsoDate } from "../time.ts";
import { repeatCase, same } from "./query.ts";
import { type ConformanceCase, type ConformanceSuite, expectRejection, expectThat } from "./suite.ts";

/** What the provider's source knows: a provider's tests answer its requests from it. */
export type PricesFixture = {
  today: IsoDate;
  instruments: readonly { instrument: InstrumentRef; currency: string; closes: readonly PricePoint[] }[];
};

export type PriceProbe = PriorityClient<PriceHistory> & {
  /** From here on the source fails; a provider without one has nothing to do. */
  failSource(): void | Promise<void>;
};

const world: InstrumentRef = { symbol: "TNSW" };
const pacific: InstrumentRef = { symbol: "TNSP" };
const unknown: InstrumentRef = { symbol: "TNSX" };

// Synthetic, as every fixture is (rule 9).
const FIXTURE: PricesFixture = {
  today: "2030-07-15",
  instruments: [
    {
      instrument: world,
      currency: "EUR",
      closes: [
        { date: "2030-05-31", close: 99.5 },
        { date: "2030-06-28", close: 101.2345 },
        // Not every day has a close.
        { date: "2030-07-11", close: 103 },
        { date: "2030-07-12", close: 102.75 },
        // An exchange can be a day ahead of the instance.
        { date: "2030-07-16", close: 500 },
      ],
    },
    { instrument: pacific, currency: "JPY", closes: [{ date: "2030-07-12", close: 2_345 }] },
  ],
};

const testCase = (
  name: string,
  run: (probe: PriceProbe) => Promise<void>,
): ConformanceCase<PricesFixture, PriceProbe> => ({
  name,
  fixture: FIXTURE,
  run,
});
const ALL = { instrument: world, from: "2030-01-01", to: "2030-07-15" };
const closesOf = async (probe: PriceProbe, from: IsoDate, to: IsoDate) =>
  (await probe.history({ instrument: world, from, to }))?.result.closes.map(({ date, close }) => `${date} ${close}`);
const known = ["2030-05-31 99.5", "2030-06-28 101.2345", "2030-07-11 103", "2030-07-12 102.75"];

const BAD_QUERIES: readonly [name: string, query: Parameters<PriceProbe["history"]>[0]][] = [
  ["a date that does not exist", { ...ALL, from: "2030-02-30" }],
  ["a range that ends before it starts", { ...ALL, from: "2030-07-15", to: "2030-07-14" }],
  ["an instrument without a symbol", { ...ALL, instrument: { symbol: " " } }],
];

export const priceHistoryConformance: ConformanceSuite<PricesFixture, PriceProbe> = {
  contractId: "price-history@1",
  cases: [
    ...BAD_QUERIES.map(([name, query]) =>
      testCase(`rejects ${name}`, (probe) =>
        expectRejection(() => probe.history(query), "invalid_input", `${name} is invalid input`),
      ),
    ),
    repeatCase<PricesFixture, PriceProbe>(FIXTURE, async (probe) => (await probe.history(ALL))?.result.closes),
    testCase("answers null for an instrument it does not know", async (probe) => {
      expectThat((await probe.history({ ...ALL, instrument: unknown })) === null, "no history");
      expectThat((await probe.latest({ instrument: unknown })) === null, "no latest price");
    }),
    testCase("answers the closes of the range, ascending, one a day", async (probe) => {
      expectThat(same(await closesOf(probe, ALL.from, ALL.to), known), "every close");
      expectThat(same(await closesOf(probe, "2030-06-28", "2030-07-11"), known.slice(1, 3)), "both ends included");
    }),
    testCase("answers a range without closes with none, not with null", async (probe) => {
      expectThat(same(await closesOf(probe, "2030-06-01", "2030-06-05"), []), "the instrument is known");
    }),
    testCase("stops at today, whatever the range and the source say", async (probe) => {
      expectThat(same(await closesOf(probe, ALL.from, "2031-12-31"), known), "no close after today");
      const latest = (await probe.latest({ instrument: world }))?.result;
      expectThat(latest?.date === "2030-07-12" && latest.close === 102.75, "the latest price is the last known one");
    }),
    testCase("says which currency a price is in", async (probe) => {
      expectThat((await probe.history(ALL))?.result.currency === "EUR", "the history's currency");
      expectThat((await probe.history({ ...ALL, instrument: pacific }))?.result.currency === "JPY", "another one");
      expectThat((await probe.latest({ instrument: pacific }))?.result.currency === "JPY", "the latest price's");
    }),
    testCase("answers what it knew when the source fails", async (probe) => {
      const before = await closesOf(probe, ALL.from, ALL.to);
      const latest = await probe.latest({ instrument: world });
      await probe.failSource();
      expectThat(same(await closesOf(probe, ALL.from, ALL.to), before), "the same history");
      expectThat(same(await probe.latest({ instrument: world }), latest), "the same latest price");
    }),
  ],
};
