import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { SafeModeBanner, SafeModeBannerView } from "../src/safe-mode/SafeModeBanner.tsx";
import { type SafeModeStatus, startSafeMode } from "../src/safe-mode/status.ts";

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const change = {
  package: "tansu-plugin-tides",
  version: "2.0.0",
  action: "install" as const,
  at: "2026-01-02T03:04:05Z",
};

describe("startSafeMode", () => {
  it("reports the status only while safe mode is on", async () => {
    const seen: SafeModeStatus[] = [];
    const urls: string[] = [];
    const answer = (response: Response | Error) => async (url: string) => {
      urls.push(url);
      if (response instanceof Error) throw response;
      return response;
    };
    const on = { active: true, change, log: ["a"] };
    startSafeMode(answer(json(on)), (status) => seen.push(status));
    startSafeMode(answer(json({ active: false })), (status) => seen.push(status));
    startSafeMode(answer(json({}, 403)), (status) => seen.push(status));
    startSafeMode(answer(new TypeError("x")), (status) => seen.push(status));
    startSafeMode(answer(json(on)), (status) => seen.push(status))();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([on]);
    expect(urls[0]).toBe("/api/_tansu/safe-mode");
  });
});

describe("SafeModeBannerView", () => {
  it("names the change, links to the plugins, and folds the log lines", async () => {
    const html = await render(<SafeModeBannerView status={{ active: true, change, log: ["one", "two"] }} />);
    expect(html).toContain("Safe mode: third-party plugins are off");
    expect(html).toContain("after installing tansu-plugin-tides 2.0.0");
    expect(html).toContain('href="/settings/plugins"');
    expect(html).toContain("<details>");
    expect(html).toContain("one\ntwo");
    const removal = await render(
      <SafeModeBannerView status={{ active: true, change: { ...change, action: "uninstall" }, log: [] }} />,
    );
    expect(removal).toContain("after uninstalling");
    expect(removal).not.toContain("<details>");
  });

  it("explains a forced safe mode, in Italian too, and shows nothing when off", async () => {
    const forced = await render(<SafeModeBannerView status={{ active: true, change: null, log: [] }} />);
    expect(forced).toContain("TANSU_SAFE_MODE is set");
    expect(forced).toContain("unset TANSU_SAFE_MODE");
    expect(await render(<SafeModeBannerView status={{ active: true, change, log: [] }} />, "it")).toContain(
      "dopo l&#x27;installazione di tansu-plugin-tides",
    );
    expect(await render(<SafeModeBannerView status={{ active: false }} />)).toBe("");
    expect(await render(<SafeModeBannerView status={null} />)).toBe("");
    expect(await render(<SafeModeBanner admin />)).toBe("");
  });
});
