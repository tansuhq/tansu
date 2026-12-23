import type { DebtScheduleRow } from "../liabilities.ts";
import { type IngestFixture, type IngestProbe, ingestionCases, releaseIntoTakenPlaces } from "./ingestion.ts";
import { type ConformanceSuite, expectThat } from "./suite.ts";

const house: DebtScheduleRow = {
  liability: "Casa & giardino",
  kind: "mortgage",
  month: "2030-03",
  balance: 900_000,
  payment: 14_000,
  interest: 4_000,
};
// Without its payment and interest, as some statements are.
const card: DebtScheduleRow = { liability: "Card", kind: "credit", month: "2030-03", balance: 0 };

export const debtsIngestConformance: ConformanceSuite<IngestFixture<DebtScheduleRow>, IngestProbe<DebtScheduleRow>> = {
  contractId: "debts.ingest@1",
  cases: [
    ...ingestionCases<DebtScheduleRow>({
      today: "2030-07-15",
      monthOf: (row) => row.month,
      // The last is a month ahead: a schedule runs into the future.
      rows: [house, card, { ...house, month: "2030-04", balance: 890_000 }, { ...house, month: "2031-04", balance: 0 }],
      changed: { ...house, month: "2030-05", balance: 880_001 },
      invalid: [
        { ...house, balance: -1 },
        { ...house, balance: 10.5 },
        { ...house, payment: -1 },
        { ...house, interest: 0.5 },
        { ...house, month: "2030-13" },
        { ...house, liability: "  " },
        { ...house, kind: "overdraft" },
        { liability: "Card", month: "2030-03", balance: 1 },
      ],
    }),
    releaseIntoTakenPlaces("2030-07-15", {
      byHand: house,
      taken: { ...house, balance: 1 },
      first: { ...card, balance: 2 },
      later: card,
    }),
    {
      name: "matches a liability by name, ignoring case and outer spaces, and leaves its kind alone",
      fixture: { today: "2030-07-15", manual: [house] },
      async run(probe) {
        const names = ["CASA & GIARDINO", " casa & giardino ", "Van", "van"];
        const batch = {
          source: "suite:one",
          mode: "upsert" as const,
          rows: names.map((liability, i) => ({
            ...house,
            liability,
            kind: "loan" as const,
            month: `2030-0${i + 1}`,
            externalId: `r${i + 1}`,
          })),
        };
        await probe.ingest(batch);
        const stored = (await probe.stored()).filter((s) => s.source !== null);
        stored.sort((a, b) => ((a.externalId as string) < (b.externalId as string) ? -1 : 1));
        const got = stored.map(({ row }) => `${row.liability} ${row.kind}`).join("|");
        expectThat(
          got === "Casa & giardino mortgage|Casa & giardino mortgage|Van loan|Van loan",
          "one liability per name, spelled as first written, of its first kind",
        );
        expectThat((await probe.ingest(batch)).unchanged === 4, "another spelling of the same name changes nothing");
      },
    },
  ],
};
