import { useSyncExternalStore } from "react";
import { isSection, type Section } from "./settings/sections.ts";

// The shell's routes (ADR 0009): Home and Settings belong to the core; every
// plugin page lives under /p/<plugin id>/<page id>. History-API navigation,
// no router library: a handful of routes do not need one.

export type Route =
  | { name: "home" }
  | { name: "settings" }
  | { name: "settings-section"; section: Section }
  | { name: "plugin-settings"; plugin: string }
  | { name: "page"; plugin: string; page: string }
  | { name: "not-found" };

const decode = (part: string): string | null => {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
};

export function parseRoute(pathname: string): Route {
  const parts = pathname.replace(/\/+$/, "").split("/").slice(1);
  if (parts.length === 0) return { name: "home" };
  if (parts.length === 1 && parts[0] === "settings") return { name: "settings" };
  if (parts.length === 2 && parts[0] === "settings" && isSection(parts[1] ?? ""))
    return { name: "settings-section", section: parts[1] as Section };
  if (parts.length === 3 && parts[0] === "settings" && parts[1] === "plugins") {
    const plugin = decode(parts[2] ?? "");
    if (plugin) return { name: "plugin-settings", plugin };
  }
  if (parts.length === 3 && parts[0] === "p") {
    const plugin = decode(parts[1] ?? "");
    const page = decode(parts[2] ?? "");
    if (plugin && page) return { name: "page", plugin, page };
  }
  return { name: "not-found" };
}

const NAVIGATED = "tansu:navigate";

type Browser = Pick<Window, "history" | "addEventListener" | "removeEventListener" | "dispatchEvent">;

/** Pushes `href` onto the history and tells every subscriber. */
export function navigate(href: string, browser: Browser = window): void {
  browser.history.pushState(null, "", href);
  browser.dispatchEvent(new Event(NAVIGATED));
}

/** Like navigate, but replaces the current entry: for a redirect, which Back should skip. */
export function redirect(href: string, browser: Browser = window): void {
  browser.history.replaceState(null, "", href);
  browser.dispatchEvent(new Event(NAVIGATED));
}

/** Calls `onChange` after each navigate() and each back or forward; returns the unsubscribe. */
export function subscribe(onChange: () => void, browser: Browser = window): () => void {
  browser.addEventListener("popstate", onChange);
  browser.addEventListener(NAVIGATED, onChange);
  return () => {
    browser.removeEventListener("popstate", onChange);
    browser.removeEventListener(NAVIGATED, onChange);
  };
}

/** The current pathname, re-rendering on navigation and on back and forward. */
export function usePathname(): string {
  return useSyncExternalStore(
    (onChange) => subscribe(onChange),
    () => window.location.pathname,
    () => "/",
  );
}

/** The current query string, re-rendering when it changes; `initial` stands in without a browser. */
export function useSearch(initial = ""): string {
  return useSyncExternalStore(
    (onChange) => subscribe(onChange),
    () => window.location.search,
    () => initial,
  );
}

type Click = Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented"> & {
  preventDefault(): void;
};

/** A link's click handler: a plain left click navigates in place; anything else (new tab, download) is the browser's. */
export function followLink(event: Click, href: string, go: (href: string) => void = navigate): void {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  go(href);
}
