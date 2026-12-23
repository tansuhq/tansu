import type { Money } from "../money.ts";
import type { MonthStatus } from "../monthly.ts";
import { addMonths, type IsoDate, type Month, type MonthRange, monthsInRange } from "../time.ts";
import { rangeCases, repeatCase, same } from "./query.ts";
import { type ConformanceCase, expectThat } from "./suite.ts";

// The cases of every dense monthly series (docs/contracts/v1.md,
// monthly-expenses@1): one entry per month, each with a status and a total.

/** The year the fixtures are in. */
export const ALL: MonthRange = { from: "2030-01", to: "2030-12" };

export const sum = (rows: readonly { amount: Money }[]) => rows.reduce((total, { amount }) => total + amount, 0);

type Entry = { month: Month; status: MonthStatus; total: Money };

/**
 * `fixture` has rows in 2030 that leave January and April empty, cancel out
 * in May, and give March, July (the current month) and August some;
 * `empty` has none.
 */
export function monthlyCases<Fixture extends { today: IsoDate }, Client>(
  fixture: Fixture,
  empty: Fixture,
  series: (client: Client, range: MonthRange) => Promise<Entry[]>,
): ConformanceCase<Fixture, Client>[] {
  return [
    ...rangeCases<Fixture, Client>(fixture, series),
    repeatCase<Fixture, Client>(fixture, (client) => series(client, ALL)),
    {
      name: "answers an empty store with empty months",
      fixture: empty,
      async run(client) {
        const months = await series(client, ALL);
        expectThat(months.length === 12, "one entry per month");
        expectThat(
          months.every((m) => m.total === 0),
          "every total is zero",
        );
        expectThat(
          months.every((m) => m.status === (m.month === empty.today.slice(0, 7) ? "partial" : "none")),
          "every month is `none`, except the current one",
        );
      },
    },
    {
      name: "has one entry per month, in order, over the longest range",
      fixture,
      async run(client) {
        for (const range of [
          ALL,
          { from: "2030-04", to: "2030-04" },
          { from: addMonths("2030-12", -599), to: "2030-12" },
        ]) {
          const months = (await series(client, range)).map(({ month }) => month);
          expectThat(same(months, [...monthsInRange(range)]), `every month from ${range.from} to ${range.to}, once`);
        }
      },
    },
    {
      name: "tells complete, partial and missing months apart",
      fixture,
      async run(client) {
        const months = new Map((await series(client, ALL)).map(({ month, status }) => [month, status]));
        const expected = (month: Month, status: MonthStatus, what: string) =>
          expectThat(months.get(month) === status, `${what} is \`${status}\``);
        expected("2030-01", "none", "a month before the first record");
        expected("2030-04", "none", "a gap");
        expected("2030-03", "complete", "a past month with rows");
        expected("2030-05", "complete", "a past month whose rows cancel out");
        expected("2030-07", "partial", "the current month");
        expected("2030-08", "partial", "a later month with rows");
        expected("2030-12", "none", "a later month without rows");
      },
    },
  ];
}
