import type { InvestmentRow } from "../investments.ts";
import { type IngestFixture, type IngestProbe, ingestionCases } from "./ingestion.ts";
import { type ConformanceSuite, expectThat } from "./suite.ts";

// Invented symbols, as every fixture is synthetic (rule 9).
const world = { symbol: "TNSW", exchange: "XETR", isin: "XX0000000011" };
const bond = { symbol: "TNSB" };
const buy: InvestmentRow = {
  date: "2030-03-04",
  instrument: world,
  kind: "buy",
  quantity: 10.5,
  amount: 105_000,
  fees: 295,
};

export const investmentsIngestConformance: ConformanceSuite<
  IngestFixture<InvestmentRow>,
  IngestProbe<InvestmentRow>
> = {
  contractId: "investments.ingest@1",
  cases: [
    ...ingestionCases<InvestmentRow>({
      today: "2030-07-15",
      monthOf: (row) => row.date.slice(0, 7),
      rows: [
        buy,
        { date: "2030-03-20", instrument: bond, kind: "buy", quantity: 3, amount: 30_000 },
        { date: "2030-04-02", instrument: world, kind: "dividend", quantity: 0, amount: 1_250 },
        { date: "2030-06-28", instrument: world, kind: "sell", quantity: 0.5, amount: 5_500, fees: 100 },
      ],
      changed: { ...buy, date: "2030-05-06", quantity: 11 },
      invalid: [
        { ...buy, amount: -1 },
        { ...buy, amount: 10.5 },
        { ...buy, fees: -1 },
        { ...buy, quantity: 0 },
        { ...buy, quantity: -1 },
        { ...buy, kind: "dividend" },
        { ...buy, kind: "short" },
        { ...buy, date: "2030-02-30" },
        { ...buy, instrument: { symbol: "  " } },
        { ...buy, instrument: "TNSW" },
      ],
    }),
    {
      name: "matches an instrument by symbol and exchange, and leaves its ISIN alone",
      fixture: { today: "2030-07-15", manual: [buy] },
      async run(probe) {
        const refs = [{ symbol: " tnsw ", exchange: "xetr" }, { ...world, isin: "XX0000000029" }, { symbol: "TNSW" }];
        const rows = refs.map((instrument, i) => ({ ...buy, instrument, externalId: `r${i + 1}` }));
        const batch = { source: "suite:one", mode: "upsert" as const, rows };
        await probe.ingest(batch);
        const stored = (await probe.stored()).filter((s) => s.source !== null);
        stored.sort((a, b) => ((a.externalId as string) < (b.externalId as string) ? -1 : 1));
        const got = stored.map(({ row: { instrument: i } }) => `${i.symbol} ${i.exchange ?? "-"} ${i.isin ?? "-"}`);
        expectThat(
          got.join("|") === "TNSW XETR XX0000000011|TNSW XETR XX0000000011|TNSW - -",
          "one instrument per symbol and exchange, with the ISIN it already had",
        );
        expectThat((await probe.ingest(batch)).unchanged === 3, "the same instruments again change nothing");
      },
    },
  ],
};
