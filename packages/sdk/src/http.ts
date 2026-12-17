import type { Logger } from "./host-api.ts";

// `api.http` (docs/plugin-api.md): the one fetch a plugin gets. The core and
// the harness both build it here, so a test meets the same rules as a server.
// Portable: AbortSignal and web streams only, no node:* (rule 12).

/** Fifteen seconds, from the request until the last byte of the body. */
export const HTTP_TIMEOUT_MS = 15_000;
/** Ten MiB of response body. */
export const HTTP_MAX_BYTES = 10 * 1024 * 1024;
/** The User-Agent of every request: no version, so the instance says nothing about itself (ADR 0015). */
export const HTTP_USER_AGENT = "Tansu";

/** `fetch`'s options plus this request's limits; both default to the values above. */
export type HttpInit = RequestInit & { timeoutMs?: number; maxBytes?: number };
export type HttpFetch = (input: string | URL | Request, init?: HttpInit) => Promise<Response>;

/** A response body over its limit: thrown before the body is read when the length is declared, or while it is read. */
export class HttpLimitError extends Error {
  readonly code = "too_large";
  readonly maxBytes: number;
  constructor(maxBytes: number) {
    super(`the response is larger than ${maxBytes} bytes`);
    this.name = "HttpLimitError";
    this.maxBytes = maxBytes;
  }
}

export type HttpClientOptions = {
  /** The transport: the platform's fetch on a server, the test's in the harness. */
  fetch: typeof fetch;
  /** Aborts every request in flight when the plugin stops. */
  signal: AbortSignal;
  logger: Logger;
  now?: () => number;
};

function positive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`api.http.fetch: ${name} must be a positive number`);
  return value;
}

/** A body that errors once more than `maxBytes` have passed; the source is cancelled with it. */
function limited(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > maxBytes) controller.error(new HttpLimitError(maxBytes));
        else controller.enqueue(chunk);
      },
    }),
  );
}

/** Builds `api.http.fetch`: a timeout, a body limit, no cookies either way, a fixed User-Agent, and a log line without the path. */
export function createHttpClient(options: HttpClientOptions): { fetch: HttpFetch } {
  const now = options.now ?? (() => Date.now());
  const fetch: HttpFetch = async (input, init = {}) => {
    const { timeoutMs, maxBytes, ...rest } = init;
    const timeout = positive(timeoutMs, HTTP_TIMEOUT_MS, "timeoutMs");
    const limit = positive(maxBytes, HTTP_MAX_BYTES, "maxBytes");
    const original = new Request(input, rest);
    const headers = new Headers(original.headers);
    headers.delete("cookie");
    headers.set("user-agent", HTTP_USER_AGENT);
    const signals = [options.signal, AbortSignal.timeout(timeout), original.signal];
    const request = new Request(original, { headers, credentials: "omit", signal: AbortSignal.any(signals) });
    // The host only: a path or a query can carry an account or a search.
    const fields = { method: request.method, host: new URL(request.url).host };
    const started = now();
    let response: Response;
    try {
      response = await options.fetch(request);
    } catch (error) {
      options.logger.warn("http request failed", { ...fields, error: (error as Error)?.name ?? "Error" });
      throw error;
    }
    options.logger.info("http request", { ...fields, status: response.status, ms: now() - started });
    const declared = Number(response.headers.get("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > limit) {
      await response.body?.cancel().catch(() => {});
      options.logger.warn("http response too large", { ...fields, status: response.status });
      throw new HttpLimitError(limit);
    }
    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete("set-cookie");
    const result = new Response(response.body ? limited(response.body, limit) : null, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
    Object.defineProperty(result, "url", { value: response.url });
    Object.defineProperty(result, "redirected", { value: response.redirected });
    return result;
  };
  return { fetch };
}
