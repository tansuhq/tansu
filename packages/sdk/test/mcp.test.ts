import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpTool } from "../src/host-api.ts";
import {
  amountText,
  checkTool,
  runTool,
  TOOL_DATA_NOTICE,
  TOOL_RESULT_MAX_LENGTH,
  ToolRefusedError,
  toolDescription,
  toolName,
} from "../src/mcp.ts";

const tool = (over: Partial<McpTool> = {}): McpTool => ({
  name: "query",
  description: "Finds rows.",
  input: z.strictObject({ limit: z.int().min(1).default(5) }),
  run: (input) => ({ got: input }),
  ...over,
});
const context = { signal: new AbortController().signal };

describe("checkTool", () => {
  it("takes a well-formed tool", () => {
    expect(() => checkTool(tool(), [tool({ name: "other" })])).not.toThrow();
  });

  it.each([
    ["a capital in the name", { name: "Query" }, /snake_case/],
    ["a hyphen in the name", { name: "my-query" }, /snake_case/],
    ["a long name", { name: "a".repeat(32) }, /31 characters/],
    ["no description", { description: " " }, /description/],
    ["a long description", { description: "a".repeat(1025) }, /description/],
    ["no run", { run: null as never }, /no run function/],
    ["an input that is not a schema", { input: {} as never }, /no JSON Schema/],
    ["an input that is not an object", { input: z.string() }, /strictObject/],
    ["an input that lets unknown fields through", { input: z.object({}) }, /strictObject/],
  ])("refuses %s", (_, over, message) => {
    expect(() => checkTool(tool(over as Partial<McpTool>))).toThrow(message);
  });

  it("refuses a second tool with the same name, and no tool at all", () => {
    expect(() => checkTool(tool(), [tool()])).toThrow(/query is registered twice/);
    expect(() => checkTool(undefined as never)).toThrow(/snake_case/);
  });
});

describe("what clients see", () => {
  it("prefixes the name and ends the description with the notice", () => {
    expect(toolName("net-worth", tool())).toBe("net-worth_query");
    expect(toolDescription(tool())).toBe(`Finds rows. ${TOOL_DATA_NOTICE}`);
  });
});

describe("runTool", () => {
  it("fills defaults and answers the value with its text", async () => {
    expect(await runTool(tool(), undefined, context)).toEqual({
      ok: true,
      value: { got: { limit: 5 } },
      text: '{"got":{"limit":5}}',
    });
  });

  it("names the field it refuses", async () => {
    const wrong = await runTool(tool(), { limit: 0 }, context);
    expect(wrong).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringContaining("limit") });
    const unknown = await runTool(tool(), { limits: 3 }, context);
    expect(unknown).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringContaining("limits") });
  });

  it("passes on a refusal's message and hides any other error's", async () => {
    const refuse = tool({
      run: () => {
        throw new ToolRefusedError("no such category");
      },
    });
    expect(await runTool(refuse, {}, context)).toEqual({ ok: false, code: "refused", message: "no such category" });
    const error = new Error("row 12: Corner shop, 45.10");
    const broken = await runTool(tool({ run: () => Promise.reject(error) }), {}, context);
    expect(broken).toMatchObject({ ok: false, code: "failed", error });
    expect(!broken.ok && broken.message).not.toContain("Corner");
  });

  it("refuses a result too long to be read whole, and one that is no object", async () => {
    const long = await runTool(tool({ run: () => ({ a: "x".repeat(TOOL_RESULT_MAX_LENGTH) }) }), {}, context);
    expect(long).toMatchObject({ ok: false, code: "too_large" });
    for (const answer of [null, [1], "text", undefined])
      expect(await runTool(tool({ run: () => answer }), {}, context)).toMatchObject({ ok: false, code: "failed" });
  });
});

describe("amountText", () => {
  it("writes minor units as an exact decimal", () => {
    expect(amountText(123456, 2)).toBe("1234.56");
    expect(amountText(-5, 2)).toBe("-0.05");
    expect(amountText(0, 2)).toBe("0.00");
    expect(amountText(1200, 0)).toBe("1200");
    expect(amountText(Number.MAX_SAFE_INTEGER, 3)).toBe("9007199254740.991");
    expect(() => amountText(0.5, 2)).toThrow(RangeError);
  });
});
