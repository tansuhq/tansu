import type { PriceHistory, PriorityClient } from "@tansuhq/contracts";
import { priceHistoryConformance } from "@tansuhq/contracts/conformance";
import { describe, it } from "vitest";
import { down, fakeYahoo, start } from "./helpers.ts";

// Rule 20: the provider passes price-history@1's conformance suite.
describe("price-history@1 conformance", () => {
  for (const testCase of priceHistoryConformance.cases)
    it(testCase.name, async () => {
      const { today, instruments } = testCase.fixture;
      const yahoo = fakeYahoo(
        Object.fromEntries(
          instruments.map(({ instrument, currency, closes }) => [
            instrument.symbol,
            { currency, closes: closes.map(({ date, close }) => [date, close]) },
          ]),
        ),
      );
      // The source answers everything it has, tomorrow's close included.
      const harness = await start(yahoo, { now: `${today}T12:00:00Z` });
      const client = harness.provided("price-history@1") as PriorityClient<PriceHistory>;
      try {
        await testCase.run({
          history: client.history,
          latest: client.latest,
          failSource: () => {
            yahoo.instead = down;
          },
        });
      } finally {
        harness.close();
      }
    });
});
