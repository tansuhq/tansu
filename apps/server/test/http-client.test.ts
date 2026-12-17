import { createServer, type IncomingMessage, type Server } from "node:http";
import { createHttpClient, HttpLimitError, type Logger } from "@tansuhq/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// api.http.fetch against a real server on loopback, through the platform's
// fetch, as a plugin on a server meets it.

let server: Server;
let origin = "";
const received: IncomingMessage[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    received.push(request);
    const path = request.url ?? "/";
    if (path.startsWith("/cookie")) {
      response.setHeader("set-cookie", "session=abc; Path=/");
      response.end("set");
    } else if (path.startsWith("/slow")) {
      response.writeHead(200);
      response.write("start");
      // Never ends: the client's timeout must.
    } else if (path.startsWith("/big")) {
      response.writeHead(200);
      const chunk = Buffer.alloc(64 * 1024);
      let sent = 0;
      const pump = () => {
        while (sent < 1024 * 1024) {
          sent += chunk.length;
          if (!response.write(chunk)) return response.once("drain", pump);
        }
        response.end();
      };
      pump();
    } else response.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function client(signal = new AbortController().signal) {
  const lines: string[] = [];
  const write = (level: string) => (message: string, fields?: Record<string, unknown>) =>
    lines.push(JSON.stringify({ level, message, ...fields }));
  const logger: Logger = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
  return { http: createHttpClient({ fetch: globalThis.fetch, signal, logger }), lines };
}

describe("api.http.fetch on a server", () => {
  it("neither sends nor keeps a cookie, and says only Tansu", async () => {
    const { http } = client();
    const first = await http.fetch(`${origin}/cookie`, { headers: { cookie: "mine=1" } });
    expect(first.headers.get("set-cookie")).toBeNull();
    await first.text();
    await (await http.fetch(`${origin}/again`)).text();
    const [one, two] = received.slice(-2);
    expect(one?.headers.cookie).toBeUndefined();
    expect(two?.headers.cookie).toBeUndefined();
    expect(two?.headers["user-agent"]).toBe("Tansu");
  });

  it("logs the host and status, not the path or query", async () => {
    const { http, lines } = client();
    await (await http.fetch(`${origin}/accounts/7?iban=X`)).text();
    const line = JSON.parse(lines.at(-1) ?? "{}");
    expect(line).toMatchObject({ level: "info", message: "http request", method: "GET", status: 200 });
    expect(line.host).toBe(new URL(origin).host);
    expect(lines.join()).not.toMatch(/accounts|iban/);
  });

  it("times out a response that never finishes", async () => {
    const { http } = client();
    const response = await http.fetch(`${origin}/slow`, { timeoutMs: 200 });
    await expect(response.text()).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("cuts off a body over the limit with an error", async () => {
    const { http } = client();
    const response = await http.fetch(`${origin}/big`, { maxBytes: 256 * 1024 });
    await expect(response.arrayBuffer()).rejects.toBeInstanceOf(HttpLimitError);
  });

  it("aborts a request in flight when the plugin stops", async () => {
    const stop = new AbortController();
    const { http } = client(stop.signal);
    const response = await http.fetch(`${origin}/slow`);
    const reading = response.text();
    stop.abort();
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
  });
});
