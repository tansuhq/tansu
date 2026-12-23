import type { CapitalGainsTax, SingleClient } from "@tansuhq/contracts";
import { capitalGainsTaxConformance } from "@tansuhq/contracts/conformance";
import { describe, expect, it } from "vitest";
import { conforms, start } from "./helpers.ts";

describe("capital-gains-tax@1 conformance", () => conforms(capitalGainsTaxConformance, {}));

it.each([
  ["equity", 26_000],
  ["fund", 26_000],
  ["other", 26_000],
  ["government-bond", 12_500],
] as const)("a gain of 1,000.00 on %s pays %d cents", async (category, expected) => {
  const harness = await start();
  const gains = harness.provided("capital-gains-tax@1") as SingleClient<CapitalGainsTax>;
  expect(await gains.tax({ year: 2026, gain: 100_000, category })).toBe(expected);
  harness.close();
});
