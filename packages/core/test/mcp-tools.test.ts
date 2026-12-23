import { type McpTool, TOOL_DATA_NOTICE } from "@tansuhq/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { LoadedPlugin } from "../src/index.ts";
import { servedTools } from "../src/index.ts";

const tool: McpTool = { name: "query", description: "Finds rows.", input: z.strictObject({}), run: () => ({}) };
const plugin = (pluginId: string, state: LoadedPlugin["state"], mcpTools: McpTool[] | null) =>
  ({ pluginId, state, registrations: mcpTools && { mcpTools } }) as unknown as LoadedPlugin;

describe("servedTools", () => {
  it("lists the ready plugins' tools under their prefixed names, and no other's (rule 30)", () => {
    const tools = servedTools([
      plugin("expenses", "ready", [tool]),
      plugin("net-worth", "ready", [tool]),
      plugin("broken", "disabled", [tool]),
      plugin("off", "disabled", null),
      plugin("plain", "ready", []),
    ]);
    expect(tools.map(({ name, pluginId }) => [name, pluginId])).toEqual([
      ["tansu_tables", "tansu"],
      ["tansu_table", "tansu"],
      ["expenses_query", "expenses"],
      ["net-worth_query", "net-worth"],
    ]);
    expect(tools[2]?.description).toBe(`Finds rows. ${TOOL_DATA_NOTICE}`);
  });
});
