import { MISSING } from "@tansuhq/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import HelloPage, { loadGreeting, watchGreeting } from "../src/pages/hello.tsx";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the hello custom page", () => {
  it("asks the plugin's own route for the greeting, with the name from the page's params", async () => {
    const fetch = vi.fn(async () => Response.json({ text: "Hello, Ada!" }));
    expect(await loadGreeting(fetch, "Ada Lovelace")).toBe("Hello, Ada!");
    expect(fetch).toHaveBeenCalledWith("/api/p/greeting-consumer/message?name=Ada%20Lovelace", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    await loadGreeting(fetch, undefined);
    expect(fetch).toHaveBeenLastCalledWith("/api/p/greeting-consumer/message", expect.any(Object));
  });

  it("shows the missing-value mark for a refusal or an answer without text", async () => {
    expect(await loadGreeting(async () => new Response("no", { status: 400 }), "x")).toBe(MISSING);
    expect(await loadGreeting(async () => Response.json({ text: 3 }), "x")).toBe(MISSING);
  });

  it("reports the greeting, or the mark when the request fails, unless cancelled first", async () => {
    const seen: string[] = [];
    watchGreeting(
      async () => Response.json({ text: "Hi" }),
      "a",
      (text) => seen.push(text),
    );
    watchGreeting(
      async () => Promise.reject(new Error("offline")),
      "b",
      (text) => seen.push(text),
    );
    const cancel = watchGreeting(
      async (_url, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
      "c",
      (text) => seen.push(text),
    );
    cancel();
    await settle();
    await settle();
    expect(seen.sort()).toEqual([MISSING, "Hi"].sort());
  });

  it("renders the mark until the greeting arrives, with a decorative icon from the UI kit", () => {
    const html = renderToStaticMarkup(<HelloPage plugin="greeting-consumer" params={{}} />);
    expect(html).toContain(`<h1 class="font-display text-2xl tracking-wide">${MISSING}</h1>`);
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  });
});
