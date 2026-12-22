import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { NavMenu, watchMenu } from "../src/NavMenu.tsx";
import { navigate } from "../src/routes.ts";

// The open and close clicks need a DOM: e2e/smoke.spec.ts presses them on a phone's viewport.

describe("NavMenu", () => {
  it("starts closed below the breakpoint only, with a button that says so", async () => {
    const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <NavMenu>
          <a href="/">Home</a>
        </NavMenu>
      </I18nextProvider>,
    );
    const button = /<button[^>]*>/.exec(html)?.[0];
    expect(button).toContain('aria-expanded="false"');
    expect(button).toContain('aria-controls="nav-menu"');
    expect(button).toMatch(/class="[^"]*\bmd:hidden\b/);
    expect(html).toContain("Menu</button>");
    expect(html).toContain('<div id="nav-menu" class="max-md:hidden"><a href="/">Home</a></div>');
  });
});

describe("watchMenu", () => {
  function open() {
    const target = new EventTarget();
    const browser = {
      history: { pushState: () => {} } as unknown as History,
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    };
    const close = vi.fn();
    const focus = vi.fn();
    const stop = watchMenu({ current: { focus } }, close, browser);
    const key = (name: string, handled = false) => {
      const event = Object.assign(new Event("keydown", { cancelable: true }), { key: name });
      if (handled) event.preventDefault();
      browser.dispatchEvent(event);
    };
    return { browser, close, focus, stop, key };
  }

  it("closes on Escape and gives the focus back to the button", () => {
    const { close, focus, key } = open();
    key("Tab");
    key("Escape", true);
    expect(close).not.toHaveBeenCalled();
    key("Escape");
    expect(close).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("closes on a navigation, and on back or forward", () => {
    const { browser, close, focus } = open();
    navigate("/settings", browser);
    browser.dispatchEvent(new Event("popstate"));
    expect(close).toHaveBeenCalledTimes(2);
    expect(focus).toHaveBeenCalledTimes(2);
  });

  it("listens no more once stopped", () => {
    const { browser, close, stop, key } = open();
    stop();
    key("Escape");
    navigate("/", browser);
    expect(close).not.toHaveBeenCalled();
  });
});
