import { createMcpHandler, McpServer, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { type McpTool, runTool, type ToolOutcome } from "@tansuhq/sdk";
import { Hono } from "hono";
import { resolveApiToken } from "./auth/api-tokens.ts";
import type { Database } from "./database.ts";
import { API_BODY_LIMIT, apiErrors, errorBody } from "./http-errors.ts";
import type { LoadedPlugin } from "./plugins/loader.ts";
import { type ServedTool, servedTools } from "./plugins/mcp-tools.ts";

// `/mcp` (ADR 0018; docs/mcp.md): the plugins' read-only tools over
// streamable HTTP, stateless, for whoever holds an API token. The official
// SDK speaks the protocol, in its 2026 revision and the 2025 ones; the token,
// the origin, the tools' rules and the log are ours.

export const TOOL_TIMEOUT_MS = 60_000;

const INSTRUCTIONS =
  "The records of one household's Tansu instance, read-only: nothing here can change them. Prefer a specific tool to the raw tables. Amounts are in the currency each answer names.";

export type McpOptions = {
  db: Database;
  plugins: () => readonly LoadedPlugin[];
  version: string;
  /** TANSU_PUBLIC_URL: the only origin a browser may call from; without it, the host the request names. */
  publicUrl?: string | null | undefined;
  log: (line: string) => void;
  now?: () => Date;
  timeoutMs?: number;
};

/**
 * What the SDK reads of a tool's input: its JSON Schema. It checks nothing,
 * because `runTool` does, as in the test harness, and a schema with a
 * default or a trim must not run twice.
 */
function inputOf(tool: McpTool): StandardSchemaWithJSON<unknown, unknown> {
  const { jsonSchema } = (tool.input as unknown as StandardSchemaWithJSON)["~standard"];
  return { "~standard": { version: 1, vendor: "tansu", jsonSchema, validate: (value) => ({ value }) } };
}

/** `run`'s outcome, or `failed` when `signal` ends first: a tool may ignore its signal. */
function orTimeout(run: Promise<ToolOutcome>, signal: AbortSignal): Promise<ToolOutcome> {
  const ended = new Promise<ToolOutcome>((resolve) => {
    const end = () =>
      resolve({ ok: false, code: "failed", message: "the tool took too long", error: signal.reason as unknown });
    if (signal.aborted) end();
    else signal.addEventListener("abort", end, { once: true });
  });
  return Promise.race([run, ended]);
}

/** Whether a browser page may send this: only one of Tansu's own. A client that is no browser sends no Origin. */
function allowedOrigin(request: Request, publicUrl: string | null | undefined): boolean {
  const origin = request.headers.get("Origin");
  if (origin === null) return true;
  if (publicUrl) return origin === new URL(publicUrl).origin;
  return URL.parse(origin)?.host === new URL(request.url).host;
}

const BEARER = /^Bearer +(\S+)$/i;

/** The app that answers `/mcp`. A session cookie or the trusted header means nothing to it. */
export function createMcp({
  db,
  plugins,
  version,
  publicUrl,
  log,
  now = () => new Date(),
  timeoutMs = TOOL_TIMEOUT_MS,
}: McpOptions): Hono {
  async function call({ name, tool }: ServedTool, input: unknown, request: AbortSignal) {
    const signal = AbortSignal.any([request, AbortSignal.timeout(timeoutMs)]);
    const outcome = await orTimeout(runTool(tool, input, { signal }), signal);
    if (outcome.ok) return { content: [{ type: "text" as const, text: outcome.text }] };
    // By name only: a message can quote a record (rule 29).
    if (outcome.code === "failed") {
      const error = outcome.error instanceof Error ? outcome.error.name : "Error";
      log(JSON.stringify({ level: "error", message: "MCP tool failed", tool: name, error }));
    }
    return { isError: true, content: [{ type: "text" as const, text: outcome.message }] };
  }

  function server(): McpServer {
    const mcp = new McpServer({ name: "tansu", version }, { instructions: INSTRUCTIONS });
    for (const served of servedTools(plugins()))
      mcp.registerTool(
        served.name,
        {
          description: served.description,
          inputSchema: inputOf(served.tool),
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        },
        (input: unknown, context) => call(served, input, context.mcpReq.signal),
      );
    return mcp;
  }

  const handler = createMcpHandler(server, {
    responseMode: "json",
    maxRequestBodySize: API_BODY_LIMIT,
    // The tools change only when the server restarts: there is nothing to subscribe to.
    maxSubscriptions: 0,
    // A client's malformed request, already answered; the SDK would write it to the console.
    logger: {},
    onerror: (error) => log(JSON.stringify({ level: "debug", message: "MCP request refused", error: error.name })),
  });

  const app = new Hono();
  apiErrors(app, log);
  app.all("/mcp", async (c) => {
    if (!allowedOrigin(c.req.raw, publicUrl))
      return c.json(errorBody("cross_site", "requests from another site are refused"), 403);
    const token = BEARER.exec(c.req.header("Authorization") ?? "")?.[1];
    if (!token || !(await resolveApiToken(db, token, now()))) {
      c.header("WWW-Authenticate", token ? 'Bearer error="invalid_token"' : "Bearer");
      return c.json(errorBody("unauthenticated", "send an API token from Settings, Account"), 401);
    }
    return handler.fetch(c.req.raw);
  });
  return app;
}
