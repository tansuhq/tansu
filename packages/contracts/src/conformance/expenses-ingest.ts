import type { ExpenseRow } from "../expenses.ts";
import { type IngestFixture, type IngestProbe, ingestionCases } from "./ingestion.ts";
import { type ConformanceSuite, expectThat } from "./suite.ts";

const monthOf = (row: ExpenseRow) => row.date.slice(0, 7);
const rent: ExpenseRow = { date: "2030-03-01", precision: "month", amount: 80_000, category: "Lodging" };
const lunch: ExpenseRow = {
  date: "2030-03-14",
  precision: "day",
  amount: 1_800,
  category: "Città & più",
  merchant: "Caffè Nº 1",
  description: "Lunch, 2 people",
};

export const expensesIngestConformance: ConformanceSuite<IngestFixture<ExpenseRow>, IngestProbe<ExpenseRow>> = {
  contractId: "expenses.ingest@1",
  cases: [
    ...ingestionCases<ExpenseRow>({
      today: "2030-07-15",
      monthOf,
      rows: [
        lunch,
        rent,
        { date: "2030-04-02", precision: "day", amount: -345, category: "Food", merchant: "Corner shop" },
        { date: "2030-06-30", precision: "day", amount: 1_250, category: "Food" },
      ],
      changed: { ...lunch, date: "2030-05-14", amount: 1_900 },
      invalid: [
        { ...lunch, amount: 10.5 },
        { ...lunch, date: "2030-02-30" },
        { ...rent, date: "2030-03-02" },
        { ...lunch, category: "  " },
        { date: "2030-03-14", precision: "day", amount: 100 },
      ],
    }),
    {
      name: "matches a category by name, ignoring case and outer spaces, and creates a missing one",
      fixture: { today: "2030-07-15", manual: [{ ...rent, category: "Lodging" }] },
      async run(probe) {
        const names = ["LODGING", " lodging ", "Garden", "garden"];
        const batch = {
          source: "suite:one",
          mode: "upsert" as const,
          rows: names.map((category, i) => ({ ...rent, category, externalId: `r${i + 1}` })),
        };
        await probe.ingest(batch);
        const stored = (await probe.stored()).filter((s) => s.source !== null);
        stored.sort((a, b) => ((a.externalId as string) < (b.externalId as string) ? -1 : 1));
        const got = stored.map((s) => s.row.category).join("|");
        expectThat(got === "Lodging|Lodging|Garden|Garden", "one category per name, spelled as first written");
        expectThat((await probe.ingest(batch)).unchanged === 4, "another spelling of the same name changes nothing");
      },
    },
  ],
};
