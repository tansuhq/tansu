import type { Liabilities, Liability, MultiClient } from "@tansuhq/contracts";
import { liabilitiesConformance } from "@tansuhq/contracts/conformance";
import type { Harness } from "@tansuhq/sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { caller, seed, start } from "./helpers.ts";

let harness: Harness;
beforeEach(async () => {
  harness = await start();
});
afterEach(() => harness.close());

const client = () => harness.provided("liabilities@1") as MultiClient<Liabilities>;
const listed = async (from: string, to: string): Promise<Liability[]> =>
  (await client().list({ from, to })).flatMap(({ result }) => result);

// Rule 20: a provider passes its contracts' conformance suites.
describe("liabilities@1 conformance", () => {
  for (const testCase of liabilitiesConformance.cases)
    it(testCase.name, async () => {
      const { today, liabilities } = testCase.fixture;
      harness.clock.set(`${today}T12:00:00Z`);
      seed(harness, liabilities);
      await testCase.run(client());
    });
});

describe("a loan the plugin works out from its terms", () => {
  const { send } = caller(() => harness);
  beforeEach(async () => {
    harness.clock.set("2030-06-15T12:00:00Z");
    const terms = { principal: 100_000, rate: 0.12, instalments: 3, firstMonth: "2030-06" };
    await send("/liabilities", "POST", { name: "Van", kind: "loan", ...terms });
  });

  it("runs into the future, projected after the current month", async () => {
    expect(await listed("2030-06", "2050-12")).toEqual([
      {
        ...{ id: "1", name: "Van", kind: "loan" },
        schedule: [
          { month: "2030-06", balance: 66_998, payment: 34_002, interest: 1_000, projected: false },
          { month: "2030-07", balance: 33_666, payment: 34_002, interest: 670, projected: true },
          { month: "2030-08", balance: 0, payment: 34_003, interest: 337, projected: true },
        ],
      },
    ]);
  });

  it("is not listed before the money comes or after it is paid off, nor is a debt with nothing on record", async () => {
    await send("/liabilities", "POST", { name: "Card", kind: "credit" });
    expect(await listed("2030-01", "2030-04")).toEqual([]);
    expect(await listed("2030-09", "2030-12")).toEqual([]);
    expect(await listed("2030-05", "2030-05")).toMatchObject([{ schedule: [{ balance: 100_000 }] }]);
  });
});

it("of several balances for a month, the one added last counts, unless one was entered by hand", async () => {
  seed(harness, [{ name: "Card", kind: "credit", schedule: [{ month: "2030-05", balance: 5 }] }]);
  const connector = (source: string, month: string, balance: number) =>
    harness.sql.all(
      `INSERT INTO debts_balances (liability_id, month, balance, connector, external_id) VALUES (1, ?, ?, ?, 'x')`,
      month,
      balance,
      source,
    );
  connector("csv:a", "2030-06", 10);
  connector("csv:b", "2030-06", 20);
  connector("csv:c", "2030-05", 30);
  const [card] = await listed("2030-01", "2030-12");
  expect(card?.schedule.map(({ balance }) => balance)).toEqual([5, 20]);
});
