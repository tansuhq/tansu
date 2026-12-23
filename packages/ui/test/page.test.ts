import { describe, expect, it, vi } from "vitest";
import { loadStrings, pageLanguage, translator, watchRoot, watchStrings } from "../src/page-entry.ts";

describe("the page's words", () => {
  it("come from the language asked for, then from English, and carry their values", () => {
    const it_ = { page: { months: "{{count}} mesi" } };
    const en = { page: { months: "{{count}} months", reset: "Back" } };
    const t = translator("fi", { fi: [it_, en], "country-it": [{ name: "Italia" }] });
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

it("follows the language and the theme of the document", () => {
  const root = { lang: "it" } as HTMLElement;
  expect([pageLanguage(root), pageLanguage()]).toEqual(["it", "en"]);
  let change = () => {};
  const [observe, disconnect, report] = [vi.fn(), vi.fn(), vi.fn()];
  class Observer {
    constructor(callback: () => void) {
      change = callback;
    }
    observe = observe;
    disconnect = disconnect;
  }
  const stop = watchRoot(report, root, Observer as unknown as typeof MutationObserver);
  expect(observe.mock.calls[0]?.[0]).toBe(root);
  change();
  expect(report).toHaveBeenCalledTimes(1);
  stop();
  expect(disconnect).toHaveBeenCalled();
});
