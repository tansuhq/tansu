import type { IncomeRow } from "../income.ts";
import { type IngestFixture, type IngestProbe, ingestionCases } from "./ingestion.ts";
import { type ConformanceSuite, expectThat } from "./suite.ts";

// Every row has a kind, which a stored row gives back as its source's.
const job: IncomeRow = { month: "2030-03", source: "Day job", kind: "work", amount: 150_000 };
const rent: IncomeRow = { month: "2030-04", source: "Città & affitti", kind: "property", amount: 40_005 };

export const incomeIngestConformance: ConformanceSuite<IngestFixture<IncomeRow>, IngestProbe<IncomeRow>> = {
  contractId: "income.ingest@1",
  cases: [
    ...ingestionCases<IncomeRow>({
      today: "2030-07-15",
      monthOf: (row) => row.month,
      // The first two are of one source and month: both are kept.
      rows: [job, { ...job, amount: 33_333 }, rent, { ...rent, month: "2030-06", amount: -500 }],
      changed: { ...job, month: "2030-05", amount: 151_000 },
      invalid: [
        { ...job, amount: 10.5 },
        { ...job, month: "2030-13" },
        { ...job, month: "2030-03-01" },
        { ...job, source: "  " },
        { ...job, kind: "salary" },
        { month: "2030-03", amount: 100 },
      ],
    }),
    {
      name: "matches a source by name, ignoring case and outer spaces, and creates a missing one",
      fixture: { today: "2030-07-15", manual: [job] },
      async run(probe) {
        const names = ["DAY JOB", " day job ", "Garden", "garden"];
        const batch = {
          source: "suite:one",
          mode: "upsert" as const,
          rows: names.map((source, i) => ({ ...job, source, externalId: `r${i + 1}` })),
        };
        await probe.ingest(batch);
        const stored = (await probe.stored()).filter((s) => s.source !== null);
        stored.sort((a, b) => ((a.externalId as string) < (b.externalId as string) ? -1 : 1));
        const got = stored.map((s) => s.row.source).join("|");
        expectThat(got === "Day job|Day job|Garden|Garden", "one source per name, spelled as first written");
        expectThat((await probe.ingest(batch)).unchanged === 4, "another spelling of the same name changes nothing");
      },
    },
    {
      name: "gives a new source the row's kind, or `other`, and leaves an existing one's alone",
      fixture: { today: "2030-07-15", manual: [job] },
      async run(probe) {
        const { kind: _, ...plain } = job;
        await probe.ingest({
          source: "suite:one",
          mode: "upsert",
          rows: [
            { ...job, kind: "other", externalId: "r1" },
            { ...plain, source: "Stall", externalId: "r2" },
            { ...plain, source: "Bonds", kind: "investment", externalId: "r3" },
          ],
        });
        const kinds = new Map((await probe.stored()).map(({ row }) => [row.source, row.kind]));
        expectThat(kinds.get("Day job") === "work", "an existing source keeps its kind");
        expectThat(kinds.get("Stall") === "other", "a source created without a kind is `other`");
        expectThat(kinds.get("Bonds") === "investment", "a source created with a kind has it");
      },
    },
  ],
};
