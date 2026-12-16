import { describe, expect, it, vi } from "vitest";
import { followLink, navigate, parseRoute, subscribe } from "../src/routes.ts";

describe("parseRoute", () => {
  it("knows the core's routes and namespaced plugin pages", () => {
    expect(parseRoute("/")).toEqual({ name: "home" });
    expect(parseRoute("/settings")).toEqual({ name: "settings" });
    expect(parseRoute("/settings/")).toEqual({ name: "settings" });
    expect(parseRoute("/p/savings-goals/goals")).toEqual({ name: "page", plugin: "savings-goals", page: "goals" });
    expect(parseRoute("/p/a%2Fb/c")).toEqual({ name: "page", plugin: "a/b", page: "c" });
    expect(parseRoute("/settings/plugins/savings-goals")).toEqual({ name: "plugin-settings", plugin: "savings-goals" });
    expect(parseRoute("/settings/backups")).toEqual({ name: "settings-section", section: "backups" });
    expect(parseRoute("/settings/plugins/")).toEqual({ name: "settings-section", section: "plugins" });
  });

  it("answers not-found for anything else", () => {
    for (const path of [
      "/p/goals",
      "/p/goals/a/b",
      "/settings/x",
      "/settings/instance/x",
      "/settings/plugins/%E0",
      "/nope",
      "/p//x",
      "/p/%E0%A4%A/x",
    ])
      expect(parseRoute(path)).toEqual({ name: "not-found" });
  });
});

describe("followLink", () => {
  const click = (overrides: Partial<MouseEvent> = {}) => ({
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    preventDefault: vi.fn(),
    ...overrides,
  });

  it("navigates in place on a plain left click", () => {
    const navigate = vi.fn();
    const event = click();
    followLink(event, "/settings", navigate);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith("/settings");
  });

  it("leaves modified, middle and already handled clicks to the browser", () => {
    for (const overrides of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
      { defaultPrevented: true },
    ]) {
      const navigate = vi.fn();
      const event = click(overrides);
      followLink(event, "/settings", navigate);
      expect(navigate).not.toHaveBeenCalled();
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
  });
});

describe("navigate and subscribe", () => {
  function fakeBrowser() {
    const target = new EventTarget();
    const pushed: string[] = [];
    const browser = {
      history: {
        pushState: (_state: unknown, _title: string, url: string) => {
          pushed.push(url);
        },
      } as unknown as History,
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    };
    return { browser, pushed };
  }

  it("pushes the address and tells subscribers, on navigate and on back or forward", () => {
    const { browser, pushed } = fakeBrowser();
    const onChange = vi.fn();
    const stop = subscribe(onChange, browser);
    navigate("/settings", browser);
    expect(pushed).toEqual(["/settings"]);
    browser.dispatchEvent(new Event("popstate"));
    expect(onChange).toHaveBeenCalledTimes(2);
    stop();
    navigate("/", browser);
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
