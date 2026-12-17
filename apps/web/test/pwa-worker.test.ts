import { describe, expect, it } from "vitest";
import { registerShellWorker } from "../src/pwa/register.ts";
import { ASSETS_CACHE, PLUGINS_CACHE, shellCache } from "../src/pwa/routing.ts";
import { type FetchEventLike, startWorker, type WorkerScope } from "../src/pwa/worker.ts";

const ORIGIN = "https://tansu.example";
const abs = (input: RequestInfo | URL) =>
  new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, ORIGIN).href;

// A Cache API over a Map, keyed by absolute URL, with the calls the worker makes.
class FakeCache {
  readonly entries = new Map<string, Response>();
  constructor(private readonly fetcher: (request: Request) => Promise<Response>) {}
  async match(input: RequestInfo | URL) {
    return this.entries.get(abs(input))?.clone();
  }
  async put(input: RequestInfo | URL, response: Response) {
    this.entries.set(abs(input), response);
  }
  async addAll(requests: Request[]) {
    for (const request of requests) {
      expect(request.cache).toBe("reload");
      const response = await this.fetcher(request);
      if (!response.ok) throw new TypeError(`addAll: ${request.url} answered ${response.status}`);
      this.entries.set(abs(request), response);
    }
  }
  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
  async delete(input: RequestInfo | URL) {
    return this.entries.delete(abs(input));
  }
}

// Response.type is "default" outside a browser; the worker keeps only "basic".
const basic = (body: string, status = 200) => {
  const response = new Response(body, { status });
  Object.defineProperty(response, "type", { value: "basic" });
  return response;
};

function harness(files: string[], version = "v2") {
  const fetched: string[] = [];
  const bodies = new Map<string, string>();
  const fetcher = async (request: Request) => {
    const url = abs(request);
    fetched.push(new URL(url).pathname);
    const body = bodies.get(new URL(url).pathname);
    return body === undefined ? basic("missing", 404) : basic(body);
  };
  const stores = new Map<string, FakeCache>();
  const caches = {
    open: async (name: string) => {
      let cache = stores.get(name);
      if (!cache) {
        cache = new FakeCache(fetcher);
        stores.set(name, cache);
      }
      return cache;
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    has: async (name: string) => stores.has(name),
    match: async () => undefined,
  } as unknown as CacheStorage;
  const listeners: Record<string, (event: never) => void> = {};
  let skipped = false;
  let claimed = false;
  const scope = {
    addEventListener: (type: string, listener: (event: never) => void) => {
      listeners[type] = listener;
    },
    skipWaiting: async () => {
      skipped = true;
    },
    clients: {
      claim: async () => {
        claimed = true;
      },
    },
    caches,
    fetch: fetcher,
    location: { origin: ORIGIN },
  } as unknown as WorkerScope;
  startWorker(scope, { version, files });

  const lifecycle = async (type: "install" | "activate") => {
    const pending: Promise<unknown>[] = [];
    (listeners[type] as (event: unknown) => void)({ waitUntil: (p: Promise<unknown>) => pending.push(p) });
    await Promise.all(pending);
  };
  /** Dispatches a fetch; the answer is null when the worker leaves it to the network. */
  const request = async (path: string, init: { method?: string; mode?: string } = {}) => {
    const pending: Promise<unknown>[] = [];
    let answer: Promise<Response> | null = null;
    const event = {
      request: { method: init.method ?? "GET", url: `${ORIGIN}${path}`, mode: init.mode ?? "cors" },
      respondWith: (response: Promise<Response>) => {
        answer = response;
      },
      waitUntil: (p: Promise<unknown>) => pending.push(p),
    } as unknown as FetchEventLike;
    (listeners.fetch as (event: unknown) => void)(event);
    const response = answer ? await (answer as Promise<Response>) : null;
    await Promise.all(pending);
    return response ? await response.text() : null;
  };
  return {
    bodies,
    fetched,
    stores,
    lifecycle,
    request,
    get skipped() {
      return skipped;
    },
    get claimed() {
      return claimed;
    },
  };
}

describe("the shell's service worker", () => {
  it("precaches the shell on install, past the HTTP cache, and takes over at once", async () => {
    const h = harness(["/", "/assets/index-a.js"]);
    h.bodies.set("/", "<html>shell v2</html>");
    h.bodies.set("/assets/index-a.js", "code");
    await h.lifecycle("install");
    expect(h.fetched).toEqual(["/", "/assets/index-a.js"]);
    expect(h.skipped).toBe(true);
    expect([...(h.stores.get(shellCache("v2"))?.entries.keys() ?? [])]).toEqual([
      `${ORIGIN}/`,
      `${ORIGIN}/assets/index-a.js`,
    ]);
  });

  it("fails the install when a file is missing, so the old shell stays", async () => {
    const h = harness(["/", "/assets/gone.js"]);
    h.bodies.set("/", "shell");
    await expect(h.lifecycle("install")).rejects.toThrow(/gone\.js/);
    expect(h.skipped).toBe(false);
  });

  it("drops older shells and the asset cache on activate, keeps plugins, and claims open pages", async () => {
    const h = harness(["/"]);
    const caches = h.stores;
    caches.set(shellCache("v1"), new FakeCache(async () => basic("")));
    caches.set(shellCache("v2"), new FakeCache(async () => basic("")));
    caches.set(ASSETS_CACHE, new FakeCache(async () => basic("")));
    caches.set(PLUGINS_CACHE, new FakeCache(async () => basic("")));
    await h.lifecycle("activate");
    expect([...caches.keys()]).toEqual([shellCache("v2"), PLUGINS_CACHE]);
    expect(h.claimed).toBe(true);
  });

  it("opens every client-side route from the precached shell, without the network", async () => {
    const h = harness(["/", "/assets/index-a.js"]);
    h.bodies.set("/", "shell v2");
    h.bodies.set("/assets/index-a.js", "code");
    await h.lifecycle("install");
    h.fetched.length = 0;
    expect(await h.request("/settings/sidebar", { mode: "navigate" })).toBe("shell v2");
    expect(await h.request("/assets/index-a.js")).toBe("code");
    expect(h.fetched).toEqual([]);
  });

  it("falls back to the network when the precache lost a file", async () => {
    const h = harness(["/"]);
    h.bodies.set("/", "from the network");
    expect(await h.request("/", { mode: "navigate" })).toBe("from the network");
  });

  it("never answers /api, writes or the probes", async () => {
    const h = harness(["/"]);
    expect(await h.request("/api/_tansu/catalog")).toBeNull();
    expect(await h.request("/api/greeting/names", { method: "POST" })).toBeNull();
    expect(await h.request("/ready")).toBeNull();
    expect(h.stores.size).toBe(0);
  });

  it("caches a hashed file that is not precached the first time, and only a complete answer", async () => {
    const h = harness(["/"]);
    h.bodies.set("/assets/inter-cyrillic-1.woff2", "font");
    expect(await h.request("/assets/inter-cyrillic-1.woff2")).toBe("font");
    expect(await h.request("/assets/inter-cyrillic-1.woff2")).toBe("font");
    expect(h.fetched).toEqual(["/assets/inter-cyrillic-1.woff2"]);
    expect(await h.request("/assets/missing-2.js")).toBe("missing");
    expect(await h.request("/assets/missing-2.js")).toBe("missing");
    expect(h.fetched).toHaveLength(3);
  });

  it("answers a plugin's asset from the cache, refreshes it, and drops the plugin's other versions", async () => {
    const h = harness(["/"]);
    h.bodies.set("/plugins/greeting-consumer/0.3.0/page.js", "old");
    h.bodies.set("/plugins/greeting-consumer/0.3.1/page.js", "first");
    h.bodies.set("/plugins/greeting-provider/0.3.0/page.js", "provider");
    expect(await h.request("/plugins/greeting-consumer/0.3.0/page.js")).toBe("old");
    expect(await h.request("/plugins/greeting-provider/0.3.0/page.js")).toBe("provider");
    expect(await h.request("/plugins/greeting-consumer/0.3.1/page.js")).toBe("first");
    h.bodies.set("/plugins/greeting-consumer/0.3.1/page.js", "second");
    expect(await h.request("/plugins/greeting-consumer/0.3.1/page.js")).toBe("first");
    expect(await h.request("/plugins/greeting-consumer/0.3.1/page.js")).toBe("second");
    expect([...(h.stores.get(PLUGINS_CACHE)?.entries.keys() ?? [])].sort()).toEqual([
      `${ORIGIN}/plugins/greeting-consumer/0.3.1/page.js`,
      `${ORIGIN}/plugins/greeting-provider/0.3.0/page.js`,
    ]);
  });

  it("serves a cached plugin asset when the refresh fails", async () => {
    const h = harness(["/"]);
    h.bodies.set("/plugins/greeting-consumer/0.3.1/page.js", "kept");
    await h.request("/plugins/greeting-consumer/0.3.1/page.js");
    h.bodies.delete("/plugins/greeting-consumer/0.3.1/page.js");
    expect(await h.request("/plugins/greeting-consumer/0.3.1/page.js")).toBe("kept");
    expect(await h.request("/plugins/greeting-consumer/0.3.1/page.js")).toBe("kept");
  });
});

describe("registerShellWorker", () => {
  it("registers /sw.js for the whole origin in a production build", async () => {
    const calls: unknown[] = [];
    const container = {
      register: async (...args: unknown[]) => {
        calls.push(args);
        return {};
      },
    };
    await registerShellWorker(container, true);
    expect(calls).toEqual([["/sw.js", { scope: "/" }]]);
  });

  it("does nothing in development or without service workers, and survives a refusal", async () => {
    const refusing = {
      register: async () => {
        throw new Error("denied");
      },
    };
    expect(registerShellWorker(refusing, false)).toBeNull();
    expect(registerShellWorker(undefined, true)).toBeNull();
    await expect(registerShellWorker(refusing, true)).resolves.toBeNull();
  });
});
