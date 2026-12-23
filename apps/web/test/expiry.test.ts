import { describe, expect, it, vi } from "vitest";
import { followExpiry } from "../src/App.tsx";
import type { Session } from "../src/auth/client.ts";
import { watchExpiry } from "../src/auth/expiry.ts";

const BASE = "https://tansu.example.org/p/expenses/log";
const answering = (status: number) => async () => new Response(null, { status });

describe("watchExpiry", () => {
  it("tells its listeners when the API answers 401, and hands the answer on", async () => {
    const watch = watchExpiry(answering(401), BASE);
    const heard = vi.fn();
    const stop = watch.subscribe(heard);
    expect((await watch.fetch("/api/p/expenses/log")).status).toBe(401);
    await watch.fetch(new URL("/api/_tansu/ui", BASE));
    await watch.fetch(new Request(new URL("/api/_tansu/users", BASE)));
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
    await watch.fetch("/api/p/expenses/log");
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it("stays quiet for other answers, other servers and /me", async () => {
    const heard = vi.fn();
    const fine = watchExpiry(answering(403), BASE);
    fine.subscribe(heard);
    await fine.fetch("/api/p/expenses/log");
    const watch = watchExpiry(answering(401), BASE);
    watch.subscribe(heard);
    for (const url of ["/api/_tansu/me", "/plugins/x/1.0.0/a.js", "https://other.example/api/x", "http://["])
      await watch.fetch(url);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("followExpiry", () => {
  const user = { id: 1, username: "ada", role: "viewer" };
  /** A server whose /me answers `me`. */
  const server = (me: () => Response) =>
    vi.fn(async (url: string) => (url.endsWith("/setup") ? Response.json({ needed: false }) : me()));
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
  function follow(me: () => Response) {
    const listeners = new Set<() => void>();
    const ended: Session[] = [];
    const fetch = server(me);
    const cancel = followExpiry(
      1,
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      fetch,
      (session) => ended.push(session),
    );
    return {
      hear: () => {
        for (const listener of [...listeners]) listener();
      },
      ended,
      fetch,
      cancel,
      listeners,
    };
  }

  it("shows the login when the session is over, asking once for many 401s", async () => {
    const { hear, ended, fetch } = follow(() => new Response(null, { status: 401 }));
    hear();
    hear();
    hear();
    await settled();
    expect(ended).toEqual([{ phase: "login" }]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("changes nothing while the user is still signed in or the server is away", async () => {
    const still = follow(() => Response.json({ user }));
    still.hear();
    await settled();
    still.hear();
    await settled();
    expect(still.fetch).toHaveBeenCalledTimes(4);
    const away = follow(() => new Response(null, { status: 502 }));
    away.hear();
    await settled();
    expect([...still.ended, ...away.ended]).toEqual([]);
  });

  it("follows a user who changed, and stops when cancelled", async () => {
    const other = follow(() => Response.json({ user: { ...user, id: 2 } }));
    other.hear();
    await settled();
    expect(other.ended).toMatchObject([{ phase: "signed-in", user: { id: 2 } }]);
    const cancelled = follow(() => new Response(null, { status: 401 }));
    cancelled.hear();
    cancelled.cancel?.();
    await settled();
    expect(cancelled.ended).toEqual([]);
    expect(cancelled.listeners.size).toBe(0);
  });

  it("does nothing with nobody signed in", () => {
    const subscribe = vi.fn();
    expect(
      followExpiry(
        null,
        subscribe,
        server(() => Response.json({ user })),
        () => {},
      ),
    ).toBeUndefined();
    expect(subscribe).not.toHaveBeenCalled();
  });
});
