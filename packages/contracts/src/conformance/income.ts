import type { SingleClient } from "../define.ts";
import type { IncomeKind, MonthlyIncome } from "../income.ts";
import type { Money } from "../money.ts";
import type { IsoDate, Month } from "../time.ts";
import { ALL, monthlyCases, sum } from "./monthly.ts";
import { same } from "./query.ts";
import { type ConformanceSuite, expectThat } from "./suite.ts";

/**
 * What an income provider seeds before a case: the instance's date and the
 * entries to store. Sources are named, because a provider assigns its own
 * ids. A provider may hold other sources too, never other entries.
 */
export type IncomeFixture = {
  today: IsoDate;
  sources: readonly { name: string; kind: IncomeKind }[];
  entries: readonly { month: Month; source: string; amount: Money }[];
};

const entry = (month: Month, source: string, amount: Money) => ({ month, source, amount });

// Synthetic, as every fixture is (rule 9). April is a gap, July is in
// progress, August is dated ahead.
const FIXTURE: IncomeFixture = {
  today: "2030-07-15",
  sources: [
    { name: "Day job", kind: "work" },
    { name: "Città & affitti", kind: "property" },
    { name: "Fund", kind: "investment" },
    { name: "Old age", kind: "pension" },
    { name: "Flea market", kind: "other" },
  ],
  entries: [
    entry("2030-02", "Day job", 150_001),
    entry("2030-03", "Day job", 150_000),
    // Two entries for one source and month add up.
    entry("2030-03", "Day job", 33_333),
    entry("2030-03", "Città & affitti", 40_005),
    entry("2030-03", "Fund", 7),
    // Paid and paid back: data whose total is zero.
    entry("2030-05", "Flea market", 2_500),
    entry("2030-05", "Flea market", -2_500),
    entry("2030-06", "Day job", 150_000),
    entry("2030-06", "Flea market", -1_200),
    entry("2030-07", "Fund", 11),
    entry("2030-08", "Old age", 60_000),
  ],
};
const EMPTY: IncomeFixture = { today: FIXTURE.today, sources: [], entries: [] };

type Client = SingleClient<MonthlyIncome>;

export const monthlyIncomeConformance: ConformanceSuite<IncomeFixture, Client> = {
  contractId: "monthly-income@1",
  cases: [
    ...monthlyCases(FIXTURE, EMPTY, (client: Client, range) => client.series(range)),
    {
      name: "lists the sources with their kind",
      fixture: FIXTURE,
      async run(client) {
        const sources = await client.sources();
        for (const { name, kind } of FIXTURE.sources) {
          const found = sources.filter((source) => source.name === name);
          expectThat(found.length === 1 && found[0]?.kind === kind, `${name} is listed once, as ${kind}`);
        }
        expectThat(new Set(sources.map(({ id }) => id)).size === sources.length, "ids are unique");
      },
    },
    {
      name: "totals each month to the minor unit, net of corrections",
      fixture: FIXTURE,
      async run(client) {
        for (const { month, total } of await client.series(ALL))
          expectThat(total === sum(FIXTURE.entries.filter((e) => e.month === month)), `${month}: the entries' sum`);
      },
    },
    {
      name: "splits each month by source",
      fixture: FIXTURE,
      async run(client) {
        const names = new Map((await client.sources()).map(({ id, name }) => [id, name]));
        for (const { month, total, bySource } of await client.series(ALL)) {
          expectThat(sum(bySource) === total, `${month}: the split adds up to the total`);
          expectThat(
            bySource.every(({ sourceId }) => names.has(sourceId)),
            `${month}: sources() lists every source`,
          );
          expectThat(
            new Set(bySource.map(({ sourceId }) => sourceId)).size === bySource.length,
            `${month}: a source appears once`,
          );
          // A source whose entries cancel out may be listed with zero or left out.
          const lines = (list: readonly { name: string | undefined; amount: Money }[]) =>
            list
              .filter(({ amount }) => amount !== 0)
              .map(({ name, amount }) => `${name} ${amount}`)
              .sort();
          const got = bySource.map(({ sourceId, amount }) => ({ name: names.get(sourceId), amount }));
          const want = FIXTURE.sources.map(({ name }) => ({
            name,
            amount: sum(FIXTURE.entries.filter((e) => e.month === month && e.source === name)),
          }));
          expectThat(same(lines(got), lines(want)), `${month}: each source's own sum`);
        }
      },
    },
  ],
};
