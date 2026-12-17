import { describe, expect, it } from "vitest";
import {
  createHttpClient,
  HTTP_MAX_BYTES,
  HTTP_TIMEOUT_MS,
  HTTP_USER_AGENT,
  HttpLimitError,
  type Logger,
} from "../src/index.ts";

type Line = { level: string; message: string; fields: Record<string, unknown> };

function client(transport: (request: Request) => Promise<Response>, signal = new AbortController().signal) {
  const lines: Line[] = [];
  const seen: Request[] = [];
  const write =
    (level: string) =>
    (message: string, fields: Record<string, unknown> = {}) =>
      lines.push({ level, message, fields });
  const logger: Logger = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
  const http = createHttpClient({
    fetch: (async (request: Request) => {
      seen.push(request);
      return transport(request);
    }) as typeof fetch,
    signal,
    logger,
    now: () => 1000,
  });
  return { http, lines, seen };
}

/** A body of `size` bytes in chunks of `chunk`, never declaring its length. */
function stream(size: number, chunk = 1024) {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= size) return controller.close();
      const n = Math.min(chunk, size - sent);
      sent += n;
      controller.enqueue(new Uint8Array(n));
    },
  });
}

describe("createHttpClient", () => {
  it("has the documented defaults", () => {
    expect(HTTP_TIMEOUT_MS).toBe(15_000);
    expect(HTTP_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(HTTP_USER_AGENT).toBe("Tansu");
  });

  it("sends no cookie, a versionless User-Agent, and keeps the caller's other headers and body", async () => {
    const { http, seen } = client(async () => new Response("ok"));
    await http.fetch("https://api.example.org/v1/rates?from=EUR", {
      method: "POST",
      headers: { cookie: "session=1", "user-agent": "Mine/2.0", authorization: "Bearer k", "x-a": "1" },
      body: "payload",
    });
    const request = seen[0] as Request;
    expect(request.headers.get("cookie")).toBeNull();
    expect(request.headers.get("user-agent")).toBe("Tansu");
    expect(request.headers.get("authorization")).toBe("Bearer k");
    expect(request.headers.get("x-a")).toBe("1");
    expect(request.credentials).toBe("omit");
    expect(await request.text()).toBe("payload");
  });

  it("drops Set-Cookie from the response and keeps status, headers and url", async () => {
    const { http } = client(async () => {
      const response = new Response("hi", {
        status: 201,
        headers: { "set-cookie": "s=1", "content-type": "text/plain" },
      });
      Object.defineProperty(response, "url", { value: "https://api.example.org/final" });
      return response;
    });
    const response = await http.fetch("https://api.example.org/");
    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.url).toBe("https://api.example.org/final");
    expect(response.redirected).toBe(false);
    expect(await response.text()).toBe("hi");
  });

  it("logs method, host and status, never the path or the query", async () => {
    const { http, lines } = client(async () => new Response(null, { status: 204 }));
    await http.fetch(new URL("https://api.example.org:8443/accounts/42?iban=x"));
    expect(lines).toEqual([
      {
        level: "info",
        message: "http request",
        fields: { method: "GET", host: "api.example.org:8443", status: 204, ms: 0 },
      },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/accounts|iban/);
  });

  it("logs a failed request by error name and rethrows it", async () => {
    const { http, lines } = client(async () => {
      throw new TypeError("fetch failed: getaddrinfo ENOTFOUND secret.example.org/path");
    });
    await expect(http.fetch("https://secret.example.org/path?q=1")).rejects.toThrow(TypeError);
    expect(lines).toEqual([
      {
        level: "warn",
        message: "http request failed",
        fields: { method: "GET", host: "secret.example.org", error: "TypeError" },
      },
    ]);
  });

  it("refuses a declared length over the limit before reading the body", async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    const { http, lines } = client(async () => new Response(body, { headers: { "content-length": "11" } }));
    await expect(http.fetch("https://example.org/", { maxBytes: 10 })).rejects.toBeInstanceOf(HttpLimitError);
    expect(cancelled).toBe(true);
    expect(lines.at(-1)).toMatchObject({ level: "warn", message: "http response too large" });
  });

  it("cuts off an undeclared body once it passes the limit", async () => {
    const { http } = client(async () => new Response(stream(5000)));
    const response = await http.fetch("https://example.org/", { maxBytes: 4096 });
    const error = await response.arrayBuffer().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpLimitError);
    expect((error as HttpLimitError).code).toBe("too_large");
  });

  it("lets a body of exactly the limit through", async () => {
    const { http } = client(async () => new Response(stream(4096)));
    const response = await http.fetch("https://example.org/", { maxBytes: 4096 });
    expect((await response.arrayBuffer()).byteLength).toBe(4096);
  });

  it("aborts on the timeout", async () => {
    const { http } = client(
      (request) =>
        new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason))),
    );
    await expect(http.fetch("https://example.org/", { timeoutMs: 20 })).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("aborts when the plugin's signal does, and when the caller's does", async () => {
    const hang = (request: Request) =>
      new Promise<Response>((_, reject) =>
        request.signal.addEventListener("abort", () => reject(request.signal.reason)),
      );
    const stop = new AbortController();
    const { http } = client(hang, stop.signal);
    const pending = http.fetch("https://example.org/");
    stop.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    const mine = new AbortController();
    const second = client(hang).http.fetch("https://example.org/", { signal: mine.signal });
    mine.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
  });

  it("refuses limits that are not positive numbers", async () => {
    const { http } = client(async () => new Response("ok"));
    await expect(http.fetch("https://example.org/", { timeoutMs: 0 })).rejects.toThrow(/timeoutMs/);
    await expect(http.fetch("https://example.org/", { maxBytes: Number.NaN })).rejects.toThrow(/maxBytes/);
  });
});
