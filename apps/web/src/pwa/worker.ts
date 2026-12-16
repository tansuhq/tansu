import {
  ASSETS_CACHE,
  otherPluginVersions,
  PLUGINS_CACHE,
  type Route,
  routeRequest,
  type ShellManifest,
  shellCache,
  staleCaches,
} from "./routing.ts";

// The shell's service worker (M2-23). sw-entry.ts hands it the worker's
// global scope; tests hand it a fake one. Every decision is routeRequest's.

type Waitable = { waitUntil(promise: Promise<unknown>): void };
export type FetchEventLike = Waitable & { request: Request; respondWith(response: Promise<Response>): void };

/** The parts of ServiceWorkerGlobalScope the worker uses. */
export type WorkerScope = {
  addEventListener(type: "install" | "activate", listener: (event: Waitable) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEventLike) => void): void;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  caches: CacheStorage;
  fetch(request: Request): Promise<Response>;
  location: { origin: string };
};

// Only a complete same-origin answer is kept: an error page or a redirect
// would otherwise be served for as long as the cache lives.
const keepable = (response: Response) => response.status === 200 && response.type === "basic";

export function startWorker(scope: WorkerScope, shell: ShellManifest): void {
  const precached = new Set(shell.files);
  const current = shellCache(shell.version);

  scope.addEventListener("install", (event) => {
    event.waitUntil(
      (async () => {
        const cache = await scope.caches.open(current);
        // Past the HTTP cache: the files must be this build's, not a copy
        // the browser kept from the one before.
        await cache.addAll(
          shell.files.map((path) => new Request(new URL(path, scope.location.origin), { cache: "reload" })),
        );
        // The new shell takes over at once; pages already open keep the
        // code they loaded, and the next load is the new version.
        await scope.skipWaiting();
      })(),
    );
  });

  scope.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        const names = await scope.caches.keys();
        await Promise.all(staleCaches(names, shell.version).map((name) => scope.caches.delete(name)));
        await scope.clients.claim();
      })(),
    );
  });

  const fromPrecache = async (request: Request, path: string) => {
    const cache = await scope.caches.open(current);
    return (await cache.match(path)) ?? scope.fetch(request);
  };

  const cacheFirst = async (request: Request) => {
    const cache = await scope.caches.open(ASSETS_CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await scope.fetch(request);
    if (keepable(response)) await cache.put(request, response.clone());
    return response;
  };

  // A plugin's files can change while it is developed without its version
  // changing (ADR 0023), so a cached copy answers and a fresh one replaces
  // it for the next load.
  const staleWhileRevalidate = async (event: FetchEventLike, route: Extract<Route, { kind: "plugin" }>) => {
    const cache = await scope.caches.open(PLUGINS_CACHE);
    const cached = await cache.match(event.request);
    const fresh = scope.fetch(event.request).then(async (response) => {
      if (keepable(response)) {
        await cache.put(event.request, response.clone());
        const keys = await cache.keys();
        const stale = otherPluginVersions(
          keys.map((key) => key.url),
          route.id,
          route.version,
        );
        await Promise.all(stale.map((url) => cache.delete(url)));
      }
      return response;
    });
    if (!cached) return fresh;
    event.waitUntil(fresh.catch(() => undefined));
    return cached;
  };

  scope.addEventListener("fetch", (event) => {
    const route = routeRequest(event.request, scope.location.origin, precached);
    if (route.kind === "network") return;
    if (route.kind === "precached") event.respondWith(fromPrecache(event.request, route.path));
    else if (route.kind === "immutable") event.respondWith(cacheFirst(event.request));
    else event.respondWith(staleWhileRevalidate(event, route));
  });
}
