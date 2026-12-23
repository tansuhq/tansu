import { checkExportTables, type McpTool, ToolRefusedError, toolDescription, toolName } from "@tansuhq/sdk";
import { z } from "zod";
import type { LoadedPlugin } from "./loader.ts";
import type { ServedTool } from "./mcp-tools.ts";

// The core's own tools (ADR 0018, raw tables): the rows behind everything,
// for what no plugin's tool answers. They read what each plugin puts in the
// instance's export and nothing else, so a setting, a secret or a table of
// the core is out of reach (docs/security-model.md, MCP).

/** Reserved: no plugin can have this id. */
const CORE = "tansu";
const PAGE = 100;
const MAX_PAGE = 500;

type Row = Readonly<Record<string, unknown>>;
type Table = { name: string; rows: readonly Row[] };

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const asRow = (value: unknown): Row => (isRow(value) ? value : { value });
const columnsOf = (rows: readonly Row[]) => [...new Set(rows.flatMap((row) => Object.keys(row)))];

type Source = { id: string; read: (signal: AbortSignal) => Promise<Table[]> };

function sources(plugins: readonly LoadedPlugin[]): Source[] {
  return plugins.flatMap(({ state, pluginId, registrations }) => {
    const exporter = registrations?.exporter;
    if (state !== "ready" || !pluginId || !exporter) return [];
    const read = async (signal: AbortSignal) =>
      checkExportTables(pluginId, await exporter({ signal })).map((table) => ({
        name: table.name,
        rows: table.format === "csv" ? table.rows : [table.data].flat().map(asRow),
      }));
    return [{ id: pluginId, read }];
  });
}

const listOf = (names: readonly string[]) => names.join(", ") || "none";

/** `tansu_tables` and `tansu_table`, over the ready plugins that export their data. */
export function tableTools(plugins: readonly LoadedPlugin[]): ServedTool[] {
  const readable = sources(plugins);

  const tables: McpTool<z.ZodObject> = {
    name: "tables",
    description:
      "The raw tables behind the other tools: each plugin's tables with their columns and number of rows. Prefer another tool when one answers the question, because it applies the household's rules and these rows do not. failed names the plugins whose tables could not be read.",
    input: z.strictObject({}),
    async run(_input, { signal }) {
      const read = await Promise.allSettled(readable.map((source) => source.read(signal)));
      return {
        tables: read.flatMap((result, index) =>
          result.status === "fulfilled"
            ? result.value.map(({ name, rows }) => ({
                ...{ plugin: readable[index]?.id, table: name },
                ...{ columns: columnsOf(rows), rows: rows.length },
              }))
            : [],
        ),
        failed: readable.filter((_, index) => read[index]?.status === "rejected").map(({ id }) => id),
      };
    },
  };

  const Page = z.strictObject({
    plugin: z.string().describe("As tansu_tables gives it"),
    table: z.string().describe("As tansu_tables gives it"),
    offset: z.int().min(0).default(0).describe("Rows to skip"),
    limit: z.int().min(1).max(MAX_PAGE).default(PAGE).describe("Rows to answer"),
  });
  const table: McpTool<typeof Page> = {
    name: "table",
    description:
      "One raw table's rows, a page at a time, in the plugin's own order. total counts all the rows, and next is the offset of the following page, null on the last. Unlike the other tools, money is stored as a whole number of minor units: 1234 is 12.34 in a currency with cents.",
    input: Page,
    async run({ plugin, table: name, offset, limit }, { signal }) {
      const source = readable.find(({ id }) => id === plugin);
      if (!source)
        throw new ToolRefusedError(`no plugin "${plugin}" has tables: ${listOf(readable.map(({ id }) => id))}`);
      const all = await source.read(signal);
      const found = all.find((candidate) => candidate.name === name);
      if (!found)
        throw new ToolRefusedError(`${plugin} has no table "${name}": ${listOf(all.map((other) => other.name))}`);
      const total = found.rows.length;
      const end = offset + limit;
      return { total, next: end < total ? end : null, rows: found.rows.slice(offset, end) };
    },
  };

  return [tables, table].map((tool) => ({
    pluginId: CORE,
    name: toolName(CORE, tool),
    description: toolDescription(tool),
    tool: tool as McpTool,
  }));
}
