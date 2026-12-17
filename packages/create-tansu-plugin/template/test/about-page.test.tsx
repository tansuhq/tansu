import { MISSING } from "@tansuhq/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import AboutPage, { loadCount, watchCount } from "../src/pages/about.tsx";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the about page", () => {
  it("asks the plugin's own route for the count", async () => {
    const fetch = vi.fn(async () => Response.json({ value: 4 }));
    expect(await loadCount(fetch)).toBe("4");
    expect(fetch).toHaveBeenCalledWith("/api/p/__PLUGIN_ID__/kpi/count", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
  });

  it("shows the missing-value mark for a refusal, an odd answer or a failed request", async () => {
    expect(await loadCount(async () => new Response("no", { status: 403 }))).toBe(MISSING);
    expect(await loadCount(async () => Response.json({ value: "4" }))).toBe(MISSING);
    const seen: string[] = [];
    watchCount(
      async () => Promise.reject(new Error("offline")),
      (text) => seen.push(text),
    );
    const cancel = watchCount(
      async (_url, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
      (text) => seen.push(text),
    );
    cancel();
    await settle();
    expect(seen).toEqual([MISSING]);
  });

  it("renders the mark until the count arrives, with a decorative icon", () => {
    const html = renderToStaticMarkup(<AboutPage plugin="__PLUGIN_ID__" params={{}} />);
    expect(html).toContain(MISSING);
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  });
});
