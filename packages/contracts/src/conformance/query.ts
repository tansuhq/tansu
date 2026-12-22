import { addMonths, type MonthRange } from "../time.ts";
import { type ConformanceCase, expectRejection, expectThat } from "./suite.ts";

// Cases every monthly query contract's suite shares (docs/contracts/v1.md,
// "Cases every query contract's suite runs").

/** Compares through JSON: contract answers are plain data. */
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const BAD_RANGES: readonly [name: string, range: MonthRange][] = [
  ["a malformed month", { from: "2030-1", to: "2030-02" }],
  ["a month that does not exist", { from: "2030-01", to: "2030-13" }],
  ["a range that ends before it starts", { from: "2030-02", to: "2030-01" }],
  ["a range over 600 months", { from: "1990-01", to: addMonths("1990-01", 600) }],
];

/** One case per bad range, each expecting `invalid_input` from `call`. */
export const rangeCases = <Fixture, Client>(
  fixture: Fixture,
  call: (client: Client, range: MonthRange) => Promise<unknown>,
): ConformanceCase<Fixture, Client>[] =>
  BAD_RANGES.map(([name, range]) => ({
    name: `rejects ${name}`,
    fixture,
    run: (client) => expectRejection(() => call(client, range), "invalid_input", `${name} is invalid input`),
  }));

/** The same call gives the same answer. */
export const repeatCase = <Fixture, Client>(
  fixture: Fixture,
  call: (client: Client) => Promise<unknown>,
): ConformanceCase<Fixture, Client> => ({
  name: "answers the same input with the same output",
  fixture,
  async run(client) {
    expectThat(same(await call(client), await call(client)), "two calls with one input give one answer");
  },
});
