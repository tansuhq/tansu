import { type McpTool, toolDescription, toolName } from "@tansuhq/sdk";
import type { LoadedPlugin } from "./loader.ts";
import { tableTools } from "./raw-tables.ts";

/** One tool as `/mcp` offers it: the prefixed name and the whole description. */
export type ServedTool = { pluginId: string; name: string; description: string; tool: McpTool };

/**
 * The core's own tools, then those of every ready plugin (rule 30);
 * `checkTool` has run on each of these at registration.
 */
export function servedTools(plugins: readonly LoadedPlugin[]): ServedTool[] {
  const contributed = plugins.flatMap(({ state, pluginId, registrations }) =>
    state === "ready" && pluginId
      ? (registrations?.mcpTools ?? []).map((tool) => ({
          pluginId,
          name: toolName(pluginId, tool),
          description: toolDescription(tool),
          tool,
        }))
      : [],
  );
  return [...tableTools(plugins), ...contributed];
}
