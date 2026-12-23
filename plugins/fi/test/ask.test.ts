import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Answer } from "../src/answer.ts";
import { createAsker, loadAnswer, loadStrings, outcome, translator, watchStrings } from "../src/pages/ask.ts";

const reply = (id: string) => Response.json({ now: id });
type Resolve = (response: Response) => void;

describe("the page's questions", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const settle = () => vi.advanceTimersByTimeAsync(200);

  it("carry what the user moved, and nothing else", async () => {
    const fetch = vi.fn(async () => reply("2030-01"));
    await loadAnswer(fetch, {});
    await loadAnswer(fetch, { withdrawalRate: "0.03", workEnds: "2035-01" });
    expect(fetch.mock.calls.map(([url]: unknown[]) => url)).toEqual([
      "/api/p/fi/simulation",
      "/api/p/fi/simulation?withdrawalRate=0.03&workEnds=2035-01",
    ]);
    await expect(loadAnswer(async () => new Response("", { status: 500 }), {})).rejects.toThrow("500");
  });

  it("wait until the user stops moving", async () => {
    const fetch = vi.fn(async () => reply("2030-01"));
    const seen: (Answer | null)[] = [];
    const asker = createAsker(fetch, (answer) => seen.push(answer));
    asker.ask({ inflation: "0.01" });
    asker.ask({ inflation: "0.02" });
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([{ now: "2030-01" }]);
  });

  it("drop an answer that arrives after a newer one", async () => {
    const waiting: Resolve[] = [];
    const seen: (string | undefined)[] = [];
    // A fetch that ignores its signal, as a reply already on its way does.
    const asker = createAsker(
      () => new Promise<Response>((resolve) => waiting.push(resolve)),
      (answer) => seen.push(answer?.now),
    );
    asker.ask({ inflation: "0.01" });
    await settle();
    asker.ask({ inflation: "0.02" });
    await settle();
    waiting[1]?.(reply("new"));
    await settle();
    waiting[0]?.(reply("old"));
    await settle();
    expect(seen).toEqual(["new"]);
  });

  it("leave the last answer in view when one fails", () => {
    const answer = { now: "2030-01" } as Answer;
    const failed = outcome({ answer, failed: false }, null);
    expect(failed).toEqual({ answer, failed: true });
    expect(outcome(failed, answer)).toEqual({ answer, failed: false });
  });

  it("report a failure once, and nothing after the page is gone", async () => {
    const seen: (Answer | null)[] = [];
    const asker = createAsker(
      async () => Promise.reject(new Error("offline")),
      (answer) => seen.push(answer),
    );
    asker.ask({});
    await settle();
    expect(seen).toEqual([null]);
    asker.ask({});
    asker.stop();
    await settle();
    expect(seen).toEqual([null]);
  });
});

describe("the page's words", () => {
  it("come from the language asked for, then from English, and carry their values", () => {
    const it_ = { page: { months: "{{count}} mesi" } };
    const en = { page: { months: "{{count}} months", reset: "Back" } };
    const t = translator({ fi: [it_, en], "country-it": [{ name: "Italia" }] });
    expect(t("page.months", { count: "3" })).toBe("3 mesi");
    expect(t("fi:page.reset")).toBe("Back");
    expect(t("country-it:name")).toBe("Italia");
    expect(t("page.months")).toBe("{{count}} mesi");
    expect([t("page"), t("nobody:knows")]).toEqual(["page", "nobody:knows"]);
  });

  it("do without a language that does not load", async () => {
    const fetch = async (url: string) => {
      if (url.endsWith("/it")) return Response.json({ a: 1 });
      if (url.endsWith("/en")) return new Response("", { status: 404 });
      throw new Error("offline");
    };
    expect(await loadStrings(fetch, "fi", "it")).toEqual([{ a: 1 }]);
    expect(await loadStrings(fetch, "fi", "de")).toEqual([]);
  });

  it("arrive together, and not after the page asked for others", async () => {
    const fetch = async (url: string) => Response.json({ from: url.split("/").slice(-2).join("/") });
    const seen: unknown[] = [];
    watchStrings(fetch, ["fi"], "it", (all) => seen.push(all))();
    await new Promise<void>((resolve) => {
      watchStrings(fetch, ["fi", "country-it"], "en", (all) => {
        seen.push(all);
        resolve();
      });
    });
    expect(seen).toEqual([{ fi: [{ from: "fi/en" }], "country-it": [{ from: "country-it/en" }] }]);
  });
});
