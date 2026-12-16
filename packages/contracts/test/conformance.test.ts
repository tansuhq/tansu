import { describe, expect, it } from "vitest";
import { conformanceSuite, runConformance } from "../src/conformance/index.ts";
import { greeting, validatingClient } from "../src/index.ts";

// Rule 20: the suite passes a correct provider and fails broken ones.

type Hello = (input: { name: string }) => unknown;
const factory = (hello: Hello) => () => validatingClient(greeting, { hello } as never, "fixture");

describe("conformanceSuite", () => {
  it("has a suite for every contract in the registry, and none for an unknown id", () => {
    expect(conformanceSuite("greeting@1").contractId).toBe("greeting@1");
    expect(() => conformanceSuite("nothing@1")).toThrow(/no conformance suite for nothing@1/);
  });
});

describe("greeting@1 conformance", () => {
  const suite = conformanceSuite("greeting@1");

  it("passes a provider that greets by name", async () => {
    const results = await runConformance(
      suite,
      factory(({ name }) => ({ text: `Hello, ${name}!` })),
    );
    expect(results.filter((result) => !result.ok)).toEqual([]);
    expect(results.length).toBeGreaterThanOrEqual(4);
  });

  it.each<[string, Hello]>([
    ["ignores the name", () => ({ text: "Hello!" })],
    ["returns a number", () => ({ text: 42 })],
    ["mangles non-ASCII names", ({ name }) => ({ text: `Hello, ${name.normalize("NFD")}` })],
    ["is not deterministic", ({ name }) => ({ text: `Hello, ${name} #${Math.random()}` })],
    [
      "throws",
      () => {
        throw new Error("down");
      },
    ],
  ])("fails a provider that %s", async (_, hello) => {
    const results = await runConformance(suite, factory(hello));
    expect(results.some((result) => !result.ok)).toBe(true);
  });

  it("fails a client that does not validate input", async () => {
    const results = await runConformance(suite, () => ({
      hello: async ({ name }: { name: string }) => ({ text: name }),
    }));
    expect(results.find((result) => !result.ok)?.name).toMatch(/rejects/);
  });

  it("names each case and carries the error of a failed one", async () => {
    const results = await runConformance(
      suite,
      factory(() => ({ text: "Hello!" })),
    );
    const failed = results.find((result) => !result.ok);
    expect(failed?.name).toEqual(expect.any(String));
    expect(failed?.error).toBeInstanceOf(Error);
  });
});
