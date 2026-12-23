import { VERSION } from "@tansuhq/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import type { CatalogModulePage } from "../src/catalog.ts";
import { CustomPageView, PageErrorBoundary } from "../src/custom/CustomPage.tsx";
import { compatible, htmlLink, importPage, lazyPage, linkStylesheet, loadPage, paramsOf } from "../src/custom/page.ts";
import { createI18n } from "../src/i18n.ts";

const page = (sdk: string): CatalogModulePage => ({
  plugin: "goals",
  id: "simulator",
  title: "goals:pages.simulator",
  kind: "module",
  url: `/plugins/goals/1.0.0/dist/simulator-${sdk}.js`,
  sdk,
});

const Page = () => null;

async function render(node: React.ReactNode) {
  const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}") });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

describe("compatible", () => {
  it("accepts a version inside the page's ui.sdk range and refuses one outside it", () => {
    expect(compatible("^0.0.0", "0.0.0")).toBe(true);
    expect(compatible("^1.2.0", "1.4.1")).toBe(true);
    expect(compatible("^1.2.0", "2.0.0")).toBe(false);
    expect(compatible("^1.2.0", "1.1.9")).toBe(false);
    expect(compatible(">=0.0.0", "0.0.0")).toBe(true);
  });

  it("counts a prerelease as its number says, as the server does for engines.tansu", () => {
    expect(compatible("^1.2.0", "1.3.0-rc.1")).toBe(true);
    expect(compatible("^1.2.0", "2.0.0-rc.1")).toBe(false);
    expect(compatible("^1.2.0", "1.2.0-rc.1")).toBe(false);
  });

  it("refuses a range it cannot read, and checks the running @tansuhq/ui by default", () => {
    expect(compatible("not a range", "1.0.0")).toBe(false);
    expect(compatible(`^${VERSION}`)).toBe(true);
    expect(compatible("^99.0.0")).toBe(false);
  });
});

describe("importPage", () => {
  it("gives the module's default export as the component", async () => {
    const load = vi.fn(async () => ({ default: Page }));
    expect(await importPage("/plugins/x/1.0.0/a.js", load)).toEqual({ default: Page });
    expect(load).toHaveBeenCalledWith("/plugins/x/1.0.0/a.js");
  });

  it("refuses a module without a component as its default export", async () => {
    await expect(importPage("/a.js", async () => ({ named: () => null }))).rejects.toThrow(
      "/a.js: the default export is not a component",
    );
    await expect(importPage("/b.js", async () => null)).rejects.toThrow("not a component");
  });

  it("passes an import failure on", async () => {
    await expect(
      importPage("/c.js", async () => {
        throw new TypeError("Failed to resolve module specifier");
      }),
    ).rejects.toThrow("Failed to resolve module specifier");
  });
});

describe("lazyPage and paramsOf", () => {
  it("keep one lazy component per URL", () => {
    const load = async () => ({ default: () => null });
    expect(lazyPage("/plugins/x/1.0.0/one.js", load)).toBe(lazyPage("/plugins/x/1.0.0/one.js", load));
    expect(lazyPage("/plugins/x/1.0.0/one.js", load)).not.toBe(lazyPage("/plugins/x/1.0.0/two.js", load));
  });

  it("forget a page that failed to load, so the next visit tries again", async () => {
    const url = "/plugins/x/1.0.0/flaky.js";
    const load = vi.fn(async () => {
      throw new Error("network");
    });
    const failed = lazyPage(url, load);
    // What React does with a lazy component when it renders it.
    const inner = failed as unknown as { _init: (payload: unknown) => unknown; _payload: unknown };
    let pending: unknown;
    try {
      inner._init(inner._payload);
    } catch (thrown) {
      pending = thrown;
    }
    await Promise.resolve(pending).catch(() => {});
    expect(load).toHaveBeenCalledTimes(1);
    expect(lazyPage(url, load)).not.toBe(failed);
  });

  it("read the query string into params", () => {
    expect(paramsOf("?year=2030&view=table")).toEqual({ year: "2030", view: "table" });
    expect(paramsOf("")).toEqual({});
  });
});

describe("page stylesheets", () => {
  /** A document that records the links appended to its head. */
  function fakeDocument() {
    const appended: { rel: string; href: string; onload: (() => void) | null; onerror: (() => void) | null }[] = [];
    const doc = {
      createElement: () => ({ rel: "", href: "", onload: null, onerror: null }),
      head: { append: (node: (typeof appended)[number]) => appended.push(node) },
    };
    return { doc: doc as never, appended };
  }

  it("htmlLink adds a stylesheet link and settles on load or on error", async () => {
    const { doc, appended } = fakeDocument();
    const link = htmlLink(doc);
    const loaded = link("/plugins/goals/1.0.0/dist/pages.css");
    expect(appended).toMatchObject([{ rel: "stylesheet", href: "/plugins/goals/1.0.0/dist/pages.css" }]);
    appended[0]?.onload?.();
    await expect(loaded).resolves.toBeUndefined();
    const failed = link("/missing.css");
    appended[1]?.onerror?.();
    await expect(failed).resolves.toBeUndefined();
  });

  it("linkStylesheet links each URL once, and a failure still settles", async () => {
    const link = vi.fn(async () => {});
    await linkStylesheet("/plugins/a/1.0.0/pages.css", link);
    await linkStylesheet("/plugins/a/1.0.0/pages.css", link);
    expect(link).toHaveBeenCalledTimes(1);
    await expect(
      linkStylesheet("/plugins/b/1.0.0/pages.css", async () => Promise.reject(new Error("x"))),
    ).resolves.toBeUndefined();
  });

  it("loadPage waits for the stylesheet before giving the page, and skips it when there is none", async () => {
    const order: string[] = [];
    const load = async () => {
      order.push("module");
      return { default: Page };
    };
    const link = async (url: string) => {
      order.push(url);
    };
    expect(await loadPage("/plugins/c/1.0.0/p.js", load, "/plugins/c/1.0.0/pages.css", link)).toEqual({
      default: Page,
    });
    expect(order).toEqual(["module", "/plugins/c/1.0.0/pages.css"]);
    expect(await loadPage("/plugins/c/1.0.0/q.js", load)).toEqual({ default: Page });
  });
});

describe("CustomPageView", () => {
  it("refuses a page built for another UI kit, naming the range and the running version", async () => {
    const html = await render(<CustomPageView page={page("^99.0.0")} search="" />);
    expect(html).toMatch(/<h1[^>]*>[^<]*simulator<\/h1>/);
    expect(html).toContain('role="alert"');
    expect(html).toContain(`This page was built for Tansu UI ^99.0.0, and this server runs ${VERSION}.`);
  });

  it("shows the loading line while a compatible page's module loads, inside the plugin's style scope", async () => {
    const html = await render(<CustomPageView page={page(`^${VERSION}`)} search="?a=1" />);
    expect(html).toContain("Loading the page…");
    expect(html).toMatch(/^<div data-tansu-plugin="goals">/);
  });
});

describe("PageErrorBoundary", () => {
  it("renders its children until something below throws, then the failure notice", () => {
    expect(PageErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    const boundary = new PageErrorBoundary({ children: "page", failed: "failed" });
    expect(boundary.render()).toBe("page");
    boundary.state = { failed: true };
    expect(boundary.render()).toBe("failed");
  });

  it("reports what was caught", () => {
    const onError = vi.fn();
    new PageErrorBoundary({ children: null, failed: null, onError }).componentDidCatch(new Error("boom"));
    expect(onError).toHaveBeenCalledWith(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    new PageErrorBoundary({ children: null, failed: null }).componentDidCatch("x");
    expect(spy).toHaveBeenCalledWith("x");
    spy.mockRestore();
  });
});
