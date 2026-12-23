import { VERSION } from "@tansuhq/ui";
import { type ComponentType, type LazyExoticComponent, lazy } from "react";
import satisfies from "semver/functions/satisfies.js";

// Custom pages (ADR 0023): a plugin-built ESM module whose default export is
// a React component. It imports react and @tansuhq/ui as bare specifiers,
// which the inline import map resolves to the shell's own copies.

/** What the shell passes a custom page (docs/plugin-api.md). */
export type CustomPageProps = { plugin: string; params: Record<string, string> };
export type CustomPage = ComponentType<CustomPageProps>;

type Load = (url: string) => Promise<unknown>;

const browserImport: Load = (url) => import(/* @vite-ignore */ url);

/** Whether a page built against the `@tansuhq/ui` range `sdk` may run on `version`. */
export function compatible(sdk: string, version: string = VERSION): boolean {
  try {
    return satisfies(version, sdk, { includePrerelease: true });
  } catch {
    return false;
  }
}

/** Imports the module at `url` and checks that its default export can be a component. */
export async function importPage(url: string, load: Load = browserImport): Promise<{ default: CustomPage }> {
  const module = (await load(url)) as { default?: unknown } | null;
  const page = module?.default;
  if (typeof page !== "function") throw new Error(`${url}: the default export is not a component`);
  return { default: page as CustomPage };
}

/** Adds a stylesheet and settles once it loaded or failed; a page without its styles still works. */
export type LinkStylesheet = (url: string) => Promise<void>;

type StyleDocument = {
  createElement(tag: "link"): Pick<HTMLLinkElement, "rel" | "href" | "onload" | "onerror">;
  head: { append(node: never): void };
};

/** A `<link rel="stylesheet">` in `doc`'s head, settled by its load or error event. */
export function htmlLink(doc: StyleDocument): LinkStylesheet {
  return (url) =>
    new Promise((resolve) => {
      const link = doc.createElement("link");
      link.rel = "stylesheet";
      link.href = url;
      link.onload = () => resolve();
      link.onerror = () => resolve();
      doc.head.append(link as never);
    });
}

const sheets = new Map<string, Promise<void>>();

/**
 * Links a plugin's page stylesheet (ADR 0028) once per URL and keeps it: its
 * rules sit under the plugin's scope, so they match nothing elsewhere.
 */
export function linkStylesheet(url: string, link: LinkStylesheet = htmlLink(document as never)): Promise<void> {
  let sheet = sheets.get(url);
  if (!sheet) {
    sheet = link(url).catch(() => {});
    sheets.set(url, sheet);
  }
  return sheet;
}

/** The page's module, once its stylesheet (if any) is in, so it never shows unstyled first. */
export async function loadPage(
  url: string,
  load: Load,
  css?: string,
  link?: LinkStylesheet,
): Promise<{ default: CustomPage }> {
  const [module] = await Promise.all([importPage(url, load), css ? linkStylesheet(css, link) : undefined]);
  return module;
}

const pages = new Map<string, LazyExoticComponent<CustomPage>>();

/**
 * One lazy component per URL, so coming back to a page does not import it
 * again. One that failed is forgotten, so coming back tries again.
 */
export function lazyPage(
  url: string,
  load: Load = browserImport,
  css?: string,
  link?: LinkStylesheet,
): LazyExoticComponent<CustomPage> {
  let page = pages.get(url);
  if (!page) {
    page = lazy(() =>
      loadPage(url, load, css, link).catch((error: unknown) => {
        pages.delete(url);
        throw error;
      }),
    );
    pages.set(url, page);
  }
  return page;
}

/** The query string's parameters, which the page receives as `params`. */
export function paramsOf(search: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(search));
}
