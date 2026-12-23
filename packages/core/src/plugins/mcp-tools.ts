import { type McpTool, toolDescription, toolName } from "@tansuhq/sdk";
import type { LoadedPlugin } from "./loader.ts";

/** One tool as `/mcp` offers it: the prefixed name and the whole description. */
export type ServedTool = { pluginId: string; name: string; description: string; tool: McpTool };

/** The tools of every ready plugin (rule 30); `checkTool` has run on each at registration. */
export function servedTools(plugins: readonly LoadedPlugin[]): ServedTool[] {
  return plugins.flatMap(({ state, pluginId, registrations }) =>
    state === "ready" && pluginId
      ? (registrations?.mcpTools ?? []).map((tool) => ({
          pluginId,
          name: toolName(pluginId, tool),
          description: toolDescription(tool),
          tool,
        }))
      : [],
  );
}
