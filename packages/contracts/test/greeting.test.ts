import { describe, expect, it } from "vitest";
import { CONTRACTS, ContractError, greeting, validatingClient } from "../src/index.ts";

describe("greeting@1", () => {
  it("is in the registry: a single query contract with hello", () => {
    expect(CONTRACTS.get("greeting@1")).toBe(greeting);
    expect(greeting.kind).toBe("query");
    expect(greeting.cardinality).toBe("single");
    expect(Object.keys(greeting.methods)).toEqual(["hello"]);
  });

  it("accepts a name of 1 to 100 characters and answers non-empty text", () => {
    const { input, output } = greeting.methods.hello;
    expect(input.safeParse({ name: "Ada" }).success).toBe(true);
    expect(input.safeParse({ name: "" }).success).toBe(false);
    expect(input.safeParse({ name: "x".repeat(101) }).success).toBe(false);
    expect(input.safeParse({}).success).toBe(false);
    expect(output.safeParse({ text: "Hello, Ada!" }).success).toBe(true);
    expect(output.safeParse({ text: "" }).success).toBe(false);
  });
});

describe("validatingClient", () => {
  const client = (hello: (input: { name: string }) => unknown) =>
    validatingClient(greeting, { hello } as never, "fixture") as { hello(input: unknown): Promise<unknown> };

  it("passes the parsed input to the provider and returns the parsed output", async () => {
    expect(await client(({ name }) => ({ text: `Hi ${name}`, extra: 1 })).hello({ name: "Ada" })).toEqual({
      text: "Hi Ada",
    });
  });

  it("rejects bad input before the provider runs, and bad output after", async () => {
    let calls = 0;
    const counting = client(() => {
      calls++;
      return { text: 3 };
    });
    await expect(counting.hello({ name: "" })).rejects.toMatchObject({ code: "invalid_input" });
    expect(calls).toBe(0);
    const error = await counting.hello({ name: "Ada" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ContractError);
    expect(error).toMatchObject({
      code: "invalid_output",
      message: "greeting@1.hello: the provider fixture returned invalid output",
    });
    await expect(counting.hello({ name: "" })).rejects.toThrow("greeting@1.hello: invalid input at name");
  });

  it("wraps a provider that throws, keeping the cause", async () => {
    const cause = new Error("down");
    const error = await client(() => {
      throw cause;
    })
      .hello({ name: "Ada" })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "ContractError", code: "provider_failed", cause });
  });

  it("answers a multi contract with one result tagged with the provider", async () => {
    const multi = { ...greeting, cardinality: "multi" as const };
    const answer = await (
      validatingClient(multi, { hello: () => ({ text: "Hi" }) } as never, "fixture") as {
        hello(input: unknown): Promise<unknown>;
      }
    ).hello({ name: "Ada" });
    expect(answer).toEqual([{ provider: "fixture", result: { text: "Hi" } }]);
  });
});
