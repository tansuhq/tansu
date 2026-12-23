import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { DiagnosticsPanel, DiagnosticsView } from "../src/settings/DiagnosticsPanel.tsx";
import {
  type DiagnosticsState,
  diagnosticsHref,
  loadDiagnostics,
  showDiagnostics,
} from "../src/settings/diagnostics.ts";

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}
const view = (state: DiagnosticsState, language: "en" | "it" = "en") =>
  render(<DiagnosticsView state={state} onShow={() => {}} />, language);

describe("loadDiagnostics", () => {
  it("lays the bundle out as the file will hold it, named after its day", async () => {
    const bundle = { bundle: 1, createdAt: "2026-06-01T02:00:00.000Z" };
    const asked: string[] = [];
    const state = await loadDiagnostics(async (url) => {
      asked.push(url);
      return new Response(JSON.stringify(bundle));
    });
    expect(asked).toEqual(["/api/_tansu/diagnostics"]);
    expect(state).toEqual({
      phase: "ready",
      text: `${JSON.stringify(bundle, null, 2)}\n`,
      fileName: "tansu-diagnostics-2026-06-01.json",
    });
    expect(await loadDiagnostics(async () => new Response("{}"))).toMatchObject({ fileName: "tansu-diagnostics.json" });
  });

  it("fails on a refusal, an answer that is not JSON and a network error", async () => {
    const offline = async () => {
      throw new TypeError("offline");
    };
    for (const fetch of [async () => new Response("{}", { status: 403 }), async () => new Response("<p>"), offline])
      expect(await loadDiagnostics(fetch)).toEqual({ phase: "failed" });
  });
});

describe("showDiagnostics", () => {
  it("waits, then shows what came", async () => {
    const seen: string[] = [];
    await showDiagnostics(
      async () => new Response("{}"),
      (state) => seen.push(state.phase),
    );
    expect(seen).toEqual(["loading", "ready"]);
  });
});

describe("the panel", () => {
  it("says what is left out before anything is asked, and offers no file yet", async () => {
    const html = await render(<DiagnosticsPanel />);
    expect(html).toContain("Diagnostics</h3>");
    expect(html).toContain("No amount, description, merchant, account, user or secret");
    expect(html).toContain("Show the file</button>");
    expect(html).not.toContain("download=");
  });

  it("shows the text, then the link that saves exactly that text", async () => {
    const text = '{\n  "bundle": 1,\n  "note": "50% & <b>"\n}\n';
    const html = await view({ phase: "ready", text, fileName: "tansu-diagnostics-2026-06-01.json" });
    expect(html).toContain("&quot;bundle&quot;: 1");
    expect(html).toContain("&lt;b&gt;");
    expect(html.indexOf("<pre")).toBeLessThan(html.indexOf("download="));
    expect(html).toContain('download="tansu-diagnostics-2026-06-01.json"');
    expect(decodeURIComponent(diagnosticsHref(text).split(",").slice(1).join(","))).toBe(text);
  });

  it("holds the button while it loads, and says so when it fails, in Italian too", async () => {
    expect(await view({ phase: "loading" })).toContain("disabled");
    const failed = await view({ phase: "failed" }, "it");
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("Non è stato possibile creare il file.");
  });
});
