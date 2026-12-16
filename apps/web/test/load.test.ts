import { describe, expect, it } from "vitest";
import type { Outcome } from "../src/blocks/data.ts";
import { loadAll, type Outcomes, outcomesKey, safeUrl, shownOutcomes } from "../src/blocks/load.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function store(initial: Outcomes = { key: "", list: [] }) {
  let state = initial;
  return {
    set: (update: (previous: Outcomes) => Outcomes) => {
      state = update(state);
    },
    get: () => state,
  };
}

describe("safeUrl", () => {
  it("gives the URL, or null when building it throws", () => {
    expect(safeUrl(() => "/u")).toBe("/u");
    expect(
      safeUrl(() => {
        throw new TypeError("no");
      }),
    ).toBeNull();
  });
});

describe("loadAll", () => {
  it("marks every URL loading, then reports each outcome in place", async () => {
    const key = outcomesKey(["/a", null, "/b"]);
    const state = store();
    loadAll({ load: async (url) => ({ url }) }, key, state.set);
    expect(state.get()).toEqual({ key, list: [{ status: "loading" }, { status: "loading" }, { status: "loading" }] });
    await settle();
    expect(state.get().list).toEqual([
      { status: "done", body: { url: "/a" } },
      { status: "loading" },
      { status: "done", body: { url: "/b" } },
    ]);
  });

  it("keeps what a refresh of the same URLs already shows, and ignores answers for other URLs", async () => {
    const key = outcomesKey(["/a"]);
    const shown: Outcome[] = [{ status: "done", body: 1 }];
    const state = store({ key, list: shown });
    let answer: (value: unknown) => void = () => {};
    loadAll({ load: () => new Promise((resolve) => (answer = resolve)) }, key, state.set);
    expect(state.get().list).toBe(shown);
    state.set(() => ({ key: "other", list: [] }));
    answer(2);
    await settle();
    expect(state.get()).toEqual({ key: "other", list: [] });
  });

  it("reports nothing once stopped", async () => {
    const key = outcomesKey(["/a"]);
    const state = store();
    loadAll({ load: async () => 1 }, key, state.set)();
    await settle();
    expect(state.get().list).toEqual([{ status: "loading" }]);
  });
});

describe("shownOutcomes", () => {
  it("shows a null URL as failed, and anything not yet reported for these URLs as loading", () => {
    const urls = ["/a", null, "/b"];
    const done: Outcome = { status: "done", body: 1 };
    expect(shownOutcomes(urls, { key: outcomesKey(urls), list: [done] })).toEqual([
      done,
      { status: "failed" },
      { status: "loading" },
    ]);
    expect(shownOutcomes(["/a"], { key: outcomesKey(["/c"]), list: [done] })).toEqual([{ status: "loading" }]);
  });
});
