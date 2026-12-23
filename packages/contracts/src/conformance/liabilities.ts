import type { ContractImplementation, MultiClient } from "../define.ts";
import type { Liabilities, Liability, LiabilityKind, LiabilityMonth } from "../liabilities.ts";
import type { Money } from "../money.ts";
import { addMonths, type IsoDate, type Month, type MonthRange, monthsBetween, monthsInRange } from "../time.ts";
import { rangeCases, repeatCase, same } from "./query.ts";
import { type ConformanceCase, type ConformanceSuite, expectThat } from "./suite.ts";

type Recorded = { month: Month; balance: Money; payment: Money; interest: Money };

/**
 * What a liabilities provider seeds before a case: the instance's date and
 * each liability's months as an imported schedule would give them.
 * Liabilities are named, because a provider assigns its own ids.
 */
export type LiabilitiesFixture = {
  today: IsoDate;
  liabilities: readonly { name: string; kind: LiabilityKind; schedule: readonly Recorded[] }[];
};

/** Repaid by `part` a month from the month after `start`, with 0.4% interest a month on what was left. */
function repaid(start: Month, principal: Money, part: Money): Recorded[] {
  const schedule: Recorded[] = [{ month: start, balance: principal, payment: 0, interest: 0 }];
  for (let left = principal; left > 0; ) {
    const interest = Math.round((left * 4) / 1000);
    const paid = Math.min(part, left);
    left -= paid;
    schedule.push({ month: addMonths(start, schedule.length), balance: left, payment: paid + interest, interest });
  }
  return schedule;
}

// Synthetic, as every fixture is (rule 9). July is the current month.
const FIXTURE: LiabilitiesFixture = {
  today: "2030-07-15",
  liabilities: [
    { name: "Casa & giardino", kind: "mortgage", schedule: repaid("2030-02", 1_000_003, 70_000) },
    // Paid off in March.
    { name: "Bicycle", kind: "loan", schedule: repaid("2029-11", 40_001, 10_001) },
    // Nothing recorded in April, May or since June.
    {
      name: "Card",
      kind: "credit",
      schedule: [
        { month: "2030-01", balance: 12_300, payment: 0, interest: 0 },
        { month: "2030-03", balance: 20_500, payment: 5_000, interest: 77 },
        { month: "2030-06", balance: 8_000, payment: 13_000, interest: 0 },
      ],
    },
    // Agreed, and not started yet.
    { name: "Roof", kind: "loan", schedule: repaid("2030-10", 90_000, 45_000) },
  ],
};
const EMPTY: LiabilitiesFixture = { today: FIXTURE.today, liabilities: [] };
const ALL: MonthRange = { from: "2029-01", to: "2032-12" };

/**
 * The months of `range` in which a liability exists: from its first to the
 * one it is paid off in. A month without a record repeats the balance with
 * no payment, up to the current month; after it, only the schedule counts.
 */
function monthsOf(schedule: readonly Recorded[], today: IsoDate, range: MonthRange): LiabilityMonth[] {
  const now = today.slice(0, 7);
  const [first, last] = [schedule[0], schedule.at(-1)];
  if (!first || !last) return [];
  const end = last.balance > 0 && now > last.month ? now : last.month;
  const recorded = new Map(schedule.map((row) => [row.month, row]));
  let balance = 0;
  const months = Array.from({ length: monthsBetween(first.month, end) + 1 }, (_, i) => {
    const month = addMonths(first.month, i);
    const row = recorded.get(month) ?? { month, balance, payment: 0, interest: 0 };
    balance = row.balance;
    return { ...row, projected: month > now };
  });
  return months.filter(({ month }) => month >= range.from && month <= range.to);
}

/** A correct provider of the fixture: what the suite compares with, and a fake for a consumer's tests. */
export function liabilitiesFixtureProvider(fixture: LiabilitiesFixture): ContractImplementation<Liabilities> {
  return {
    list: (range) =>
      fixture.liabilities
        .map(({ schedule, ...liability }, i) => ({
          id: `l${i + 1}`,
          ...liability,
          schedule: monthsOf(schedule, fixture.today, range),
        }))
        .filter(({ schedule }) => schedule.length > 0),
  };
}

type Client = MultiClient<Liabilities>;
const only = async (client: Client, range: MonthRange): Promise<Liability[]> =>
  (await client.list(range)).flatMap(({ result }) => result);

const testCase = (
  name: string,
  run: (client: Client) => Promise<void>,
): ConformanceCase<LiabilitiesFixture, Client> => ({
  name,
  fixture: FIXTURE,
  run,
});

export const liabilitiesConformance: ConformanceSuite<LiabilitiesFixture, Client> = {
  contractId: "liabilities@1",
  cases: [
    ...rangeCases<LiabilitiesFixture, Client>(FIXTURE, only),
    repeatCase<LiabilitiesFixture, Client>(FIXTURE, (client) => only(client, ALL)),
    {
      name: "answers an empty store with no liabilities",
      fixture: EMPTY,
      run: async (client) => expectThat((await only(client, ALL)).length === 0, "nothing is owed"),
    },
    testCase("lists each liability once, with its kind", async (client) => {
      const listed = await only(client, ALL);
      const line = ({ name, kind }: { name: string; kind: LiabilityKind }) => `${kind} ${name}`;
      expectThat(same(listed.map(line).sort(), FIXTURE.liabilities.map(line).sort()), "each name and kind, once");
      expectThat(new Set(listed.map(({ id }) => id)).size === listed.length, "ids are unique");
    }),
    testCase("covers every month from the first to the one it is paid off in", async (client) => {
      for (const { name, schedule } of await only(client, ALL)) {
        const months = schedule.map(({ month }) => month);
        const range = { from: months[0] as Month, to: months.at(-1) as Month };
        expectThat(range.from <= range.to && same(months, [...monthsInRange(range)]), `${name}: ascending, no gaps`);
        expectThat(
          schedule.slice(0, -1).every(({ balance }) => balance > 0),
          `${name}: ends in the first month with nothing left`,
        );
      }
    }),
    testCase("splits each payment of a mortgage or loan into interest and what it takes off", async (client) => {
      for (const { name, kind, schedule } of await only(client, ALL)) {
        if (kind !== "mortgage" && kind !== "loan") continue;
        schedule.slice(1).forEach(({ month, balance, payment, interest }, i) => {
          const off = (schedule[i] as LiabilityMonth).balance - balance;
          expectThat(Math.abs(payment - interest - off) <= 1, `${name}, ${month}: payment = interest + principal`);
        });
      }
    }),
    testCase("marks the months after the current one as projected", async (client) => {
      for (const { name, schedule } of await only(client, ALL))
        for (const { month, projected } of schedule)
          expectThat(projected === month > "2030-07", `${name}, ${month}: projected or not`);
    }),
    testCase("answers a range with exactly its months, balances and payments", async (client) => {
      const reference = liabilitiesFixtureProvider(FIXTURE);
      const plain = (list: readonly Liability[]) =>
        list
          .map(({ name, schedule }) => ({
            name,
            schedule: schedule.map((m) => [m.month, m.balance, m.payment, m.interest]),
          }))
          .sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const range of [
        ALL,
        { from: "2030-05", to: "2030-05" },
        { from: "2030-04", to: "2030-09" },
        { from: "2031-01", to: "2040-12" },
      ]) {
        const want = plain((await reference.list(range)) as Liability[]);
        expectThat(same(plain(await only(client, range)), want), `the schedules from ${range.from} to ${range.to}`);
      }
    }),
    testCase("leaves out what is paid off before the range or starts after it", async (client) => {
      const names = async (from: Month, to: Month) => (await only(client, { from, to })).map(({ name }) => name);
      expectThat((await names("2030-03", "2030-12")).includes("Bicycle"), "listed in the month it is paid off");
      expectThat(!(await names("2030-04", "2030-12")).includes("Bicycle"), "not listed after it");
      expectThat(!(await names("2030-01", "2030-09")).includes("Roof"), "not listed before it starts");
    }),
  ],
};
