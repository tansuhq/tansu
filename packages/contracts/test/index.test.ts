import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.ts";

describe("@tansuhq/contracts", () => {
  it("exports the primitives' schemas and helpers", () => {
    for (const name of [
      "MoneySchema",
      "NonNegativeMoneySchema",
      "roundMinor",
      "MonthSchema",
      "IsoDateSchema",
      "PrecisionSchema",
      "RateSchema",
      "MonthRangeSchema",
      "addMonths",
      "monthsBetween",
      "monthsInRange",
      "MAX_RANGE_MONTHS",
    ]) {
      expect(contracts, name).toHaveProperty(name);
    }
  });
});
