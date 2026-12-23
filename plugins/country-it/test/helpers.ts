import type { ConformanceSuite, RulesFixture } from "@tansuhq/contracts/conformance";
import { createHarness } from "@tansuhq/sdk/testing";
import { expect, it } from "vitest";
import plugin from "../src/index.ts";

export const start = (config: Record<string, unknown> = {}, more: { instance?: { baseCurrency: string } } = {}) =>
  createHarness({ dir: new URL("..", import.meta.url).pathname, plugin, config, ...more });

/** One test per case of a rule contract's suite, with an invented person's settings where it asks for them. */
export function conforms<Client>(suite: ConformanceSuite<RulesFixture, Client>, complete: Record<string, unknown>) {
  for (const testCase of suite.cases)
    it(testCase.name, async () => {
      const harness = await start(testCase.fixture.settings === "complete" ? complete : {});
      await testCase.run(harness.provided(suite.contractId) as Client);
      harness.close();
    });
  it("runs the suite", () => expect(suite.cases.length).toBeGreaterThan(0));
}

// Not any region's or municipality's.
export const SURTAXES = { regionalSurtax: ["15000: 1.5", "2.5"], municipalSurtax: ["0.8"] };
