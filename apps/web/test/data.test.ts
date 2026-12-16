import { KpiDataSchema } from "@tansuhq/ui/spec";
import { describe, expect, it } from "vitest";
import { blockView, createDataScope, DataError, type Outcome, startLoad } from "../src/blocks/data.ts";

describe("createDataScope", () => {
  it("shares one request between identical URLs", async () => {
    const calls: string[] = [];
    const scope = createDataScope(async (url) => {
      calls.push(url);
      return Response.json({ value: 1 });
    });
    const [a, b, c] = await Promise.all([scope.load("/api/p/x/a"), scope.load("/api/p/x/a"), scope.load("/api/p/x/b")]);
    expect(a).toEqual({ value: 1 });
    expect(b).toBe(a);
    expect(c).toEqual({ value: 1 });
    expect(calls).toEqual(["/api/p/x/a", "/api/p/x/b"]);
  });

  it("sends the session cookie and aborts what is in flight when the page goes", async () => {
    let seen: RequestInit | undefined;
    const scope = createDataScope(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          seen = init;
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const pending = scope.load("/api/p/x/slow");
    expect(seen?.credentials).toBe("same-origin");
    scope.abort();
    await expect(pending).rejects.toThrow("aborted");
    expect(seen?.signal?.aborted).toBe(true);
    scope.load("/api/p/x/slow");
    expect(seen?.signal?.aborted).toBe(false);
  });

  it("rejects an error status with a DataError", async () => {
    const scope = createDataScope(async () => new Response(null, { status: 500 }));
    await expect(scope.load("/api/p/x/a")).rejects.toBeInstanceOf(DataError);
  });

  it("refreshes: forgets every answer, counts, and tells each listener until it stops listening", async () => {
    let calls = 0;
    const scope = createDataScope(async () => Response.json({ call: ++calls }));
    await scope.load("/api/p/x/a");
    const heard: number[] = [];
    const stop = scope.subscribe(() => heard.push(scope.generation()));
    expect(scope.generation()).toBe(0);
    const { refresh } = scope;
    refresh();
    expect(await scope.load("/api/p/x/a")).toEqual({ call: 2 });
    stop();
    scope.refresh();
    expect(heard).toEqual([1]);
    expect(scope.generation()).toBe(2);
  });

  it("keeps an answer but not a failure, so asking again fetches again", async () => {
    let calls = 0;
    const scope = createDataScope(async () =>
      ++calls === 1 ? new Response(null, { status: 502 }) : Response.json({}),
    );
    await expect(scope.load("/api/p/x/a")).rejects.toBeInstanceOf(DataError);
    await expect(scope.load("/api/p/x/a")).resolves.toEqual({});
    await scope.load("/api/p/x/a");
    expect(calls).toBe(2);
  });

  it("does not let a request aborted with the page forget the next page's request", async () => {
    let calls = 0;
    const scope = createDataScope(
      (_url, init) =>
        new Promise((resolve, reject) => {
          calls += 1;
          if (calls === 1)
            init?.signal?.addEventListener("abort", () => reject(new DOMException("gone", "AbortError")));
          else resolve(Response.json({ fresh: true }));
        }),
    );
    const old = scope.load("/api/p/x/a");
    scope.abort();
    const fresh = scope.load("/api/p/x/a");
    await expect(old).rejects.toThrow("gone");
    expect(scope.load("/api/p/x/a")).toBe(fresh);
    expect(calls).toBe(2);
  });
});

describe("blockView", () => {
  const empty = (data: { value: number | null }) => data.value === null;

  it("maps each outcome to a state", () => {
    expect(blockView({ status: "loading" }, KpiDataSchema, empty)).toEqual({ state: "loading" });
    expect(blockView({ status: "failed" }, KpiDataSchema, empty)).toEqual({
      state: "error",
      problem: "the request failed",
    });
    expect(blockView({ status: "done", body: { unavailable: "x:missing" } }, KpiDataSchema, empty)).toEqual({
      state: "unavailable",
      key: "x:missing",
    });
    expect(blockView({ status: "done", body: { value: null } }, KpiDataSchema, empty)).toEqual({ state: "empty" });
    expect(blockView({ status: "done", body: { value: 3, previous: 2 } }, KpiDataSchema, empty)).toEqual({
      state: "ready",
      data: { value: 3, previous: 2 },
    });
  });

  it("shows a response of the wrong shape as an error, never a crash", () => {
    const view = blockView({ status: "done", body: { value: "3" } }, KpiDataSchema, empty);
    expect(view.state).toBe("error");
    expect(blockView({ status: "done", body: null }, KpiDataSchema, empty).state).toBe("error");
  });
});

describe("startLoad", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const scopeOf = (load: () => Promise<unknown>) => ({ load, abort() {} });

  it("reports the body", async () => {
    const outcomes: Outcome[] = [];
    startLoad(
      scopeOf(async () => ({ value: 1 })),
      "/u",
      (o) => outcomes.push(o),
    );
    await settle();
    expect(outcomes).toEqual([{ status: "done", body: { value: 1 } }]);
  });

  it("reports and logs a failure, but not an abort", async () => {
    const outcomes: Outcome[] = [];
    const logged: string[] = [];
    startLoad(
      scopeOf(async () => Promise.reject(new DataError("/u", 500))),
      "/u",
      (o) => outcomes.push(o),
      (m) => logged.push(m),
    );
    startLoad(
      scopeOf(async () => Promise.reject("odd")),
      "/u",
      (o) => outcomes.push(o),
      (m) => logged.push(m),
    );
    startLoad(
      scopeOf(async () => Promise.reject(new DOMException("aborted", "AbortError"))),
      "/u",
      (o) => outcomes.push(o),
      (m) => logged.push(m),
    );
    await settle();
    expect(outcomes).toEqual([{ status: "failed" }, { status: "failed" }]);
    expect(logged).toEqual(["tansu: /u: 500", "tansu: odd"]);
  });

  it("reports nothing once cancelled", async () => {
    const outcomes: Outcome[] = [];
    startLoad(
      scopeOf(async () => ({ value: 1 })),
      "/u",
      (o) => outcomes.push(o),
    )();
    startLoad(
      scopeOf(async () => Promise.reject(new Error("x"))),
      "/u",
      (o) => outcomes.push(o),
      () => {},
    )();
    await settle();
    expect(outcomes).toEqual([]);
  });
});
