import { describe, expect, it } from "vitest";
import {
  assetsFixtureProvider,
  investmentBalancesConformance,
  investmentsIngestConformance,
  type PriceProbe,
  type PricesFixture,
  priceHistoryConformance,
  runConformance,
} from "../src/conformance/index.ts";
import {
  type AssetBalances,
  assetBalances,
  CONTRACTS,
  ContractError,
  type ContractImplementation,
  firstAnswer,
  type InvestmentRow,
  InvestmentRowSchema,
  investmentsIngest,
  type MultiClient,
  type PriceHistory,
  type PricePoint,
  type PriceSeries,
  priceHistory,
  validatingClient,
} from "../src/index.ts";
import { FLAWS, handler, type Ingest, probe, type RowType } from "./ingest-reference.ts";

const failed = (results: { name: string; ok: boolean }[]) =>
  results
    .filter(({ ok }) => !ok)
    .map(({ name }) => name)
    .join("\n");

type Prices = ContractImplementation<PriceHistory>;
type Source = { down: boolean };

/** The simplest correct provider: it asks the fixture each time, and keeps what it heard. */
function reference({ today, instruments }: PricesFixture, source: Source): Prices {
  const cache = new Map<string, PriceSeries>();
  const read = (symbol: string): PriceSeries | null => {
    const found = instruments.find(({ instrument }) => instrument.symbol === symbol);
    if (source.down || !found) return cache.get(symbol) ?? null;
    const closes = found.closes.filter(({ date }) => date <= today);
    const series = { currency: found.currency, closes, asOf: `${today}T12:00:00Z` };
    cache.set(symbol, series);
    return series;
  };
  return {
    history: async ({ instrument, from, to }) => {
      const series = read(instrument.symbol);
      return series && { ...series, closes: series.closes.filter(({ date }) => date >= from && date <= to) };
    },
    latest: async ({ instrument }) => {
      const series = read(instrument.symbol);
      const last = series?.closes.at(-1);
      return series && last ? { ...last, currency: series.currency } : null;
    },
  };
}
type Alter = (good: Prices, source: Source, fixture: PricesFixture) => Prices;
const pricing = async (alter: Alter = (good) => good) =>
  failed(
    await runConformance(priceHistoryConformance, (fixture): PriceProbe => {
      const source = { down: false };
      const provider = alter(reference(fixture, source), source, fixture);
      return {
        ...(validatingClient(priceHistory, provider, "reference") as unknown as Omit<PriceProbe, "failSource">),
        failSource: () => {
          source.down = true;
        },
      };
    }),
  );

describe("price-history@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("price-history@1")).toBe(priceHistory);
    expect(await pricing()).toBe("");
  });

  const closes =
    (change: (closes: PricePoint[]) => PricePoint[]): Alter =>
    (good) => ({
      ...good,
      history: async (q) => {
        const series = await good.history(q);
        return series && { ...series, closes: change(series.closes) };
      },
    });

  it.each<[string, Alter, RegExp]>([
    ["is in descending order", closes((all) => [...all].reverse()), /ascending/],
    ["ignores the range", (g) => ({ ...g, history: (q) => g.history({ ...q, from: "2000-01-01" }) }), /of the range/],
    ["answers a price of zero", closes((all) => all.map((p) => ({ ...p, close: 0 }))), /of the range/],
    [
      "calls a quiet range unknown",
      (g) => ({ ...g, history: async (q) => ((await g.history(q))?.closes.length ? g.history(q) : null) }),
      /not with null/,
    ],
    ["shows tomorrow's close", (_, source, f) => reference({ ...f, today: "2030-12-31" }, source), /stops at today/],
    [
      "invents an instrument",
      (g) => ({ ...g, latest: async (q) => (await g.latest(q)) ?? { date: "2030-07-12", close: 1, currency: "EUR" } }),
      /does not know/,
    ],
    [
      "calls everything euros",
      (g) => ({
        ...g,
        history: async (q) => {
          const series = await g.history(q);
          return series && { ...series, currency: "EUR" };
        },
      }),
      /which currency/,
    ],
    [
      "fails with its source",
      (g, source) => ({
        ...g,
        history: async (q) => {
          if (source.down) throw new Error("down");
          return g.history(q);
        },
      }),
      /source fails/,
    ],
  ])("fails a provider that %s", async (_, alter, name) => {
    expect(await pricing(alter)).toMatch(name);
  });
});

describe("firstAnswer", () => {
  const answers = (...given: unknown[]) => {
    const asked: number[] = [];
    const answer = firstAnswer(
      given.map((_, i) => `p${i}`),
      async (index) => {
        asked.push(index);
        if (given[index] instanceof Error) throw given[index];
        return given[index];
      },
    );
    return { asked, answer };
  };
  const down = new Error("down");

  it("takes the first answer and asks nobody after it", async () => {
    const { answer, asked } = answers(null, 7, 8);
    expect(await answer).toEqual({ provider: "p1", result: 7 });
    expect(asked).toEqual([0, 1]);
  });

  it("passes over a provider that fails, and says so only when nobody answers", async () => {
    expect(await answers(down, 7).answer).toEqual({ provider: "p1", result: 7 });
    await expect(answers(down, null).answer).rejects.toBe(down);
    expect(await answers(null, null).answer).toBeNull();
    expect(await answers().answer).toBeNull();
  });

  it("stops at an input the contract refuses", async () => {
    const bad = new ContractError("invalid_input", "price-history@1", "latest", "bad");
    const { answer, asked } = answers(bad, 7);
    await expect(answer).rejects.toBe(bad);
    expect(asked).toEqual([0]);
  });
});

const keyOf = ({ instrument: { symbol, exchange } }: InvestmentRow) => `${symbol} ${exchange}`;
const INVESTMENTS: RowType<InvestmentRow> = {
  schema: InvestmentRowSchema,
  month: (row) => row.date.slice(0, 7),
  settle: (row, rows) => {
    const same = rows.find((other) => keyOf(other) === keyOf(row));
    return { ...row, instrument: same?.instrument ?? row.instrument };
  },
  changes: "asset-balances@1",
};
const ingesting = async (ingest: Ingest<InvestmentRow>) =>
  failed(await runConformance(investmentsIngestConformance, probe(investmentsIngest, ingest)));

describe("investments.ingest@1 conformance", () => {
  it("is registered and passes a correct provider", async () => {
    expect(CONTRACTS.get("investments.ingest@1")).toBe(investmentsIngest);
    expect(await ingesting(handler(INVESTMENTS))).toBe("");
  });

  it.each([...FLAWS, ["splits names", /matches an instrument/] as const])(
    "fails a provider that %s",
    async (flaw, name) => {
      expect(await ingesting(handler(INVESTMENTS, flaw))).toMatch(name);
    },
  );
});

describe("asset-balances@1 for a provider of investments", () => {
  it("passes a correct one, and every account is a liquid investment with its cost", async () => {
    const results = await runConformance(
      investmentBalancesConformance,
      (fixture) =>
        validatingClient(
          assetBalances,
          assetsFixtureProvider(fixture),
          "reference",
        ) as unknown as MultiClient<AssetBalances>,
    );
    expect(failed(results)).toBe("");
    const accounts = investmentBalancesConformance.cases.flatMap(({ fixture }) => fixture.accounts);
    expect(accounts.every((a) => a.class === "investments" && a.liquid)).toBe(true);
    expect(accounts.flatMap((a) => a.balances).every((b) => b.costBasis !== undefined)).toBe(true);
  });
});
