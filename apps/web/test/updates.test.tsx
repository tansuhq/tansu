import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { UpdatesPanel, UpdatesView } from "../src/settings/UpdatesPanel.tsx";
import { startUpdates, type UpdateInfo, type UpdatesState, updateSummary } from "../src/settings/updates.ts";

const instance = { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "en-GB", timeZone: "Europe/Rome" };
const info = (over: Partial<UpdateInfo>): UpdateInfo => ({
  enabled: true,
  current: "0.3.1",
  latest: "0.4.0",
  notes: "https://github.com/tansuhq/tansu/releases/tag/v0.4.0",
  status: "newer",
  checkedAt: "2026-06-01T02:00:00.000Z",
  ...over,
});

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

const load = (fetch: (url: string) => Promise<Response>) =>
  new Promise<UpdatesState>((resolve) => {
    startUpdates(fetch, resolve);
  });

describe("updates", () => {
  it("sums the check up in one sentence key", () => {
    expect(updateSummary(info({}))).toBe("settings.updates.status.newer");
    expect(updateSummary(info({ status: null }))).toBe("settings.updates.status.pending");
    expect(updateSummary(info({ enabled: false }))).toBe("settings.updates.off");
  });

  it("loads the status, and fails on a refusal or a network error", async () => {
    expect(await load(async () => new Response(JSON.stringify(info({}))))).toEqual({ phase: "ready", info: info({}) });
    expect(await load(async () => new Response("{}", { status: 403 }))).toEqual({ phase: "failed" });
    expect(
      await load(async () => {
        throw new TypeError("offline");
      }),
    ).toEqual({ phase: "failed" });
  });

  it("drops an answer that comes after the panel went away", async () => {
    const seen: UpdatesState[] = [];
    let answer: (response: Response) => void = () => {};
    const stop = startUpdates(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
      (state) => seen.push(state),
    );
    stop();
    answer(new Response(JSON.stringify(info({}))));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([]);
  });
});

describe("UpdatesView", () => {
  it("shows this version, the newer release with its notes, and when it was checked", async () => {
    const html = await render(<UpdatesView state={{ phase: "ready", info: info({}) }} instance={instance} />);
    expect(html).toContain("0.3.1");
    expect(html).toContain("Tansu 0.4.0 is available.");
    expect(html).toContain('href="https://github.com/tansuhq/tansu/releases/tag/v0.4.0"');
    expect(html).toContain('rel="noreferrer"');
    expect(html).toContain("1 Jun 2026, 04:00");
  });

  it("says when the check is off, not done yet, or up to date, without a link", async () => {
    const off = await render(
      <UpdatesView
        state={{ phase: "ready", info: info({ enabled: false, latest: null, status: null, checkedAt: null }) }}
        instance={instance}
      />,
      "it",
    );
    expect(off).toContain("TANSU_UPDATE_CHECK=false");
    expect(off).not.toContain("Ultima release");
    const current = await render(
      <UpdatesView
        state={{ phase: "ready", info: info({ latest: "0.3.1", status: "current" }) }}
        instance={instance}
      />,
    );
    expect(current).toContain("This is the latest release.");
    expect(current).not.toContain("<a ");
    expect(await render(<UpdatesView state={{ phase: "failed" }} instance={instance} />)).toContain('role="alert"');
    expect(await render(<UpdatesView state={{ phase: "loading" }} instance={instance} />)).toContain(
      'aria-busy="true"',
    );
  });

  it("renders the panel with its heading, loading at first", async () => {
    const html = await render(<UpdatesPanel instance={instance} />, "it");
    expect(html).toContain("Aggiornamenti");
    expect(html).toContain('aria-busy="true"');
  });
});
