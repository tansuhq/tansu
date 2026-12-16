import { conformanceSuite } from "@tansuhq/contracts/conformance";
import { createHarness } from "@tansuhq/sdk/testing";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.ts";

const dir = new URL("..", import.meta.url).pathname;

// Rule 20: the provider passes greeting@1's conformance suite.
describe("greeting@1 conformance", () => {
  for (const testCase of conformanceSuite("greeting@1").cases)
    it(testCase.name, async () => {
      const harness = await createHarness({ dir, plugin });
      try {
        await testCase.run(harness.provided("greeting@1"));
      } finally {
        harness.close();
      }
    });
});

type Hello = { hello(input: { name: string }): Promise<{ text: string }> };

describe("greeting-provider", () => {
  it("says Hello when no salutation is configured", async () => {
    const harness = await createHarness({ dir, plugin });
    expect(await (harness.provided("greeting@1") as Hello).hello({ name: "Ada" })).toEqual({ text: "Hello, Ada!" });
    harness.close();
  });

  it("uses the configured salutation, and a new one after config.changed", async () => {
    const harness = await createHarness({ dir, plugin, config: { salutation: "Ciao" } });
    const client = harness.provided("greeting@1") as Hello;
    expect(await client.hello({ name: "Ada" })).toEqual({ text: "Ciao, Ada!" });
    await harness.dispatch("config.changed", { config: { salutation: "Ahoy" } });
    expect(await client.hello({ name: "Ada" })).toEqual({ text: "Ahoy, Ada!" });
    await harness.dispatch("config.changed", { config: { salutation: "  " } });
    expect(await client.hello({ name: "Ada" })).toEqual({ text: "Hello, Ada!" });
    harness.close();
  });
});
