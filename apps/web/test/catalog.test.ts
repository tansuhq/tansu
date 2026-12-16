import { describe, expect, it } from "vitest";
import {
  CATALOG_URL,
  type Catalog,
  type CatalogState,
  EMPTY_CATALOG,
  loadCatalog,
  namespacesOf,
  watchCatalog,
} from "../src/catalog.ts";

const kpi = { spec: 1, type: "kpi", title: "budget:kpi.k", data: { path: "k" }, format: "number" } as const;
const catalog: Catalog = {
  instance: { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "en-US", timeZone: "UTC" },
  pages: [
    {
      plugin: "goals",
      id: "goals",
      title: "goals:pages.goals",
      kind: "module",
      url: "/plugins/goals/1.0.0/dist/goals.js",
      sdk: "^0.0.0",
    },
  ],
  widgets: [{ plugin: "budget", id: "w", title: "budget:widgets.w", size: { w: 4, h: 2 }, spec: kpi }],
  settings: [],
  nav: [{ plugin: "goals", page: "goals", title: "goals:pages.goals", icon: "target", weight: 1, group: "plan:nav.g" }],
};

describe("loadCatalog", () => {
  it("fetches the catalog with the session cookie", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const result = await loadCatalog(async (url, init) => {
      calls.push([url, init]);
      return Response.json(catalog);
    });
    expect(result).toEqual(catalog);
    expect(calls[0]?.[0]).toBe(CATALOG_URL);
    expect(calls[0]?.[1]?.credentials).toBe("same-origin");
  });

  it("gives an empty catalog to a visitor who is not signed in", async () => {
    expect(await loadCatalog(async () => new Response(null, { status: 401 }))).toBe(EMPTY_CATALOG);
  });

  it("fails on any other error", async () => {
    await expect(loadCatalog(async () => new Response(null, { status: 500 }))).rejects.toThrow("catalog: 500");
  });
});

describe("namespacesOf", () => {
  it("lists each namespace the catalog's keys use, once", () => {
    expect(namespacesOf(catalog)).toEqual(["budget", "goals", "plan"]);
    expect(namespacesOf(EMPTY_CATALOG)).toEqual([]);
  });

  it("includes a plugin that only has settings, so the settings list shows its name", () => {
    const settingsOnly = { ...EMPTY_CATALOG, settings: [{ plugin: "rates", title: "rates:name" }] };
    expect(namespacesOf(settingsOnly)).toEqual(["rates"]);
  });
});

describe("watchCatalog", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("loads the namespaces, then reports the catalog", async () => {
    const loaded: string[][] = [];
    const reports: CatalogState[] = [];
    watchCatalog(
      async () => Response.json(catalog),
      async (namespaces) => loaded.push(namespaces),
      (state) => reports.push(state),
    );
    await settle();
    expect(loaded).toEqual([["budget", "goals", "plan"]]);
    expect(reports).toEqual([{ catalog, failed: false }]);
  });

  it("reports a failure as an empty catalog", async () => {
    const reports: CatalogState[] = [];
    watchCatalog(
      async () => new Response(null, { status: 503 }),
      async () => {},
      (state) => reports.push(state),
    );
    await settle();
    expect(reports).toEqual([{ catalog: EMPTY_CATALOG, failed: true }]);
  });

  it("reports nothing once stopped", async () => {
    const reports: CatalogState[] = [];
    const ok = watchCatalog(
      async () => Response.json(catalog),
      async () => {},
      (state) => reports.push(state),
    );
    const failing = watchCatalog(
      async () => new Response(null, { status: 500 }),
      async () => {},
      (state) => reports.push(state),
    );
    ok();
    failing();
    await settle();
    expect(reports).toEqual([]);
  });
});
