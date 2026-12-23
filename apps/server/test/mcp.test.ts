import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { argon2idHasher } from "@tansuhq/adapter-node";
import { createApiToken, createMcp, createUser, type LoadedPlugin, revokeApiToken, updateUser } from "@tansuhq/core";
import { type McpTool, TOOL_DATA_NOTICE, ToolRefusedError } from "@tansuhq/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { boot } from "../src/boot.ts";

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

const ORIGIN = "https://tansu.example";
type Send = (request: Request) => Response | Promise<Response>;

async function start() {
  const base = mkdtempSync(join(tmpdir(), "tansu-mcp-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>shell</title>");
  const standardPluginsDir = join(import.meta.dirname, "../../../plugins");
  const server = await boot({ dataDir: join(base, "data"), webRoot, standardPluginsDir, publicUrl: ORIGIN });
  closing.push(server.close);
  const user = { username: "vic", password: "correct horse battery", role: "viewer" as const };
  await createUser(server.database.db, argon2idHasher(), user);
  const { token, id } = await createApiToken(server.database.db, 1, { name: "x", days: 30 });
  return { server, db: server.database.db, token, id, send: (request: Request) => server.app.request(request) };
}

/** The official client, connected through `send`; `mode` is the protocol's era. */
async function connect(send: Send, token: string, mode: "legacy" | { pin: string } = { pin: "2026-07-28" }) {
  const client = new Client({ name: "test", version: "0" }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: async (url, init) => send(new Request(url, init as RequestInit)),
  });
  await client.connect(transport);
  closing.push(() => client.close());
  return client;
}
const textOf = (result: unknown) => (result as { content: { text: string }[] }).content[0]?.text ?? "";

const post = (send: Send, headers: Record<string, string>, body: string = '{"jsonrpc":"2.0","id":1,"method":"ping"}') =>
  send(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body,
    }),
  );

describe("/mcp", () => {
  it("lists and calls the plugins' tools for a client of either era", async () => {
    const { send, token } = await start();
    for (const mode of ["legacy", { pin: "2026-07-28" }] as const) {
      const client = await connect(send, token, mode);
      const { tools } = await client.listTools();
      const names = tools.map(({ name }) => name);
      for (const name of [
        "tansu_tables",
        "tansu_table",
        "expenses_query",
        "expenses_structure",
        "expenses_current_month",
        "net-worth_overview",
        "net-worth_series",
        "investments_portfolio",
        "fi_projection",
      ])
        expect(names).toContain(name);
      for (const tool of tools) {
        expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
        expect(tool.description).toContain(TOOL_DATA_NOTICE);
        expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      }
      const overview = await client.callTool({ name: "net-worth_overview", arguments: {} });
      expect(overview.isError).toBeFalsy();
      expect(JSON.parse(textOf(overview))).toMatchObject({ currency: "EUR" });
      const wrong = await client.callTool({ name: "expenses_query", arguments: { categry: "Food" } });
      expect(wrong.isError).toBe(true);
      expect(textOf(wrong)).toContain("categry");
    }
  });

  it("answers 401 without a valid token, whatever else the request carries", async () => {
    const { server, db, send, token, id } = await start();
    const login = await server.app.request("/api/_tansu/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "vic", password: "correct horse battery" }),
    });
    const cookie = login.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    for (const headers of [{}, { cookie }, { Authorization: "Basic eDp5" }] as Record<string, string>[]) {
      const response = await post(send, headers);
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
    }
    const authorized = { Authorization: `Bearer ${token}` };
    expect((await post(send, authorized)).status).toBe(200);
    await updateUser(db, 1, { disabled: true });
    expect((await post(send, authorized)).status).toBe(401);
    await updateUser(db, 1, { disabled: false });
    expect((await post(send, authorized)).status).toBe(200);
    await revokeApiToken(db, 1, id);
    const revoked = await post(send, authorized);
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get("WWW-Authenticate")).toBe('Bearer error="invalid_token"');
  });

  it("refuses another site, a body over the limit, and what is no POST", async () => {
    const { send, token } = await start();
    const Authorization = `Bearer ${token}`;
    expect((await post(send, { Authorization, Origin: "https://evil.example" })).status).toBe(403);
    expect((await post(send, { Authorization, Origin: "null" })).status).toBe(403);
    expect((await post(send, { Authorization, Origin: ORIGIN })).status).toBe(200);
    expect((await post(send, { Authorization }, JSON.stringify("x".repeat(1024 * 1024)))).status).toBe(413);
    const page = await send(new Request(`${ORIGIN}/mcp`, { headers: { Authorization } }));
    expect(page.status).toBe(405);
    expect(await page.text()).not.toContain("shell");
    expect(page.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("createMcp", () => {
  const tool = (name: string, run: McpTool["run"]): McpTool => ({
    name,
    description: "x",
    input: z.strictObject({ text: z.string().trim().default(" kept ") }),
    run,
  });
  const plugin = (pluginId: string, state: LoadedPlugin["state"], mcpTools: McpTool[]) =>
    ({ pluginId, state, registrations: { mcpTools, exporter: null } }) as unknown as LoadedPlugin;

  async function toolbox() {
    const { db, token } = await start();
    const lines: string[] = [];
    const plugins = [
      plugin("toys", "ready", [
        tool("echo", (input) => input as Record<string, unknown>),
        tool("refuse", () => {
          throw new ToolRefusedError("no such thing");
        }),
        tool("crash", () => {
          throw new RangeError("Rent 1234.56");
        }),
        tool("hang", () => new Promise(() => {})),
      ]),
      plugin("off", "disabled", [tool("echo", () => ({}))]),
    ];
    const mcp = createMcp({ db, plugins: () => plugins, version: "0", log: (line) => lines.push(line), timeoutMs: 50 });
    const send: Send = (request) => mcp.fetch(request);
    return { client: await connect(send, token), lines, send, token };
  }

  it("checks an input once, and passes on what the tool refuses", async () => {
    const { client } = await toolbox();
    expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain("off_echo");
    expect(textOf(await client.callTool({ name: "toys_echo", arguments: { text: " a " } }))).toBe('{"text":"a"}');
    expect(textOf(await client.callTool({ name: "toys_echo", arguments: {} }))).toBe('{"text":" kept "}');
    const refused = await client.callTool({ name: "toys_refuse", arguments: {} });
    expect([refused.isError, textOf(refused)]).toEqual([true, "no such thing"]);
    await expect(client.callTool({ name: "off_echo", arguments: {} })).rejects.toThrow();
  });

  it("logs a failure and a time-out by name, and tells the client nothing of them", async () => {
    const { client, lines } = await toolbox();
    const crash = await client.callTool({ name: "toys_crash", arguments: {} });
    expect([crash.isError, textOf(crash)]).toEqual([true, "the tool failed; the server's log says why"]);
    const hang = await client.callTool({ name: "toys_hang", arguments: {} });
    expect([hang.isError, textOf(hang)]).toEqual([true, "the tool took too long"]);
    const failures = lines.map((line) => JSON.parse(line)).filter(({ level }) => level === "error");
    expect(failures).toEqual([
      { level: "error", message: "MCP tool failed", tool: "toys_crash", error: "RangeError" },
      { level: "error", message: "MCP tool failed", tool: "toys_hang", error: "TimeoutError" },
    ]);
    expect(lines.join()).not.toContain("1234.56");
  });

  it("without a public address, takes a browser's request only from the host it names", async () => {
    const { send, token } = await toolbox();
    const Authorization = `Bearer ${token}`;
    expect((await post(send, { Authorization, Origin: "http://tansu.example" })).status).toBe(200);
    expect((await post(send, { Authorization, Origin: "http://tansu.example:81" })).status).toBe(403);
  });
});
